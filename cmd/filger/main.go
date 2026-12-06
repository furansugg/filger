package main

import (
	"context"
	"flag"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/filger/filger/internal/config"
	"github.com/filger/filger/internal/db"
	"github.com/filger/filger/internal/server"
	"github.com/filger/filger/web"
)

var version = "1.0.0"

func main() {
	var (
		configPath string
		hostFlag   string
		portFlag   int
		dataDir    string
		showVer    bool
	)

	flag.StringVar(&configPath, "config", "filger.yaml", "Path to YAML configuration file")
	flag.StringVar(&hostFlag, "host", "", "Override bind host (default: 127.0.0.1)")
	flag.IntVar(&portFlag, "port", 0, "Override bind port (default: 8080)")
	flag.StringVar(&dataDir, "data-dir", "", "Override data directory (default: ./data)")
	flag.BoolVar(&showVer, "version", false, "Print version and exit")
	flag.Parse()

	if showVer {
		fmt.Printf("Filger v%s\n", version)
		return
	}

	cfg, err := config.Load(configPath)
	if err != nil {
		log.Fatalf("load config: %v", err)
	}
	if hostFlag != "" {
		cfg.Server.Host = hostFlag
	}
	if portFlag > 0 {
		cfg.Server.Port = portFlag
	}
	if dataDir != "" {
		cfg.Storage.DataDir = dataDir
	}
	cfg.Normalize()

	if err := cfg.EnsureDirs(); err != nil {
		log.Fatalf("prepare data directories: %v", err)
	}

	database, err := db.Open(cfg.DBPath())
	if err != nil {
		log.Fatalf("open database: %v", err)
	}
	defer database.Close()

	srv := server.New(cfg, database, web.DistFS())
	defer srv.Close()

	addr := fmt.Sprintf("%s:%d", cfg.Server.Host, cfg.Server.Port)
	httpSrv := &http.Server{
		Addr:              addr,
		Handler:           srv.Handler(),
		ReadHeaderTimeout: 15 * time.Second,
		IdleTimeout:       120 * time.Second,
	}

	go func() {
		sigCh := make(chan os.Signal, 1)
		signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)
		sig := <-sigCh
		log.Printf("received %s, shutting down Filger...", sig)
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		_ = httpSrv.Shutdown(ctx)
	}()

	scheme := "http"
	if cfg.Server.TLSCert != "" && cfg.Server.TLSKey != "" {
		scheme = "https"
	}
	log.Printf("Filger v%s listening on %s://%s (data: %s)", version, scheme, addr, cfg.Storage.DataDir)
	if cfg.Media.FFmpegPath != "" {
		log.Printf("FFmpeg detected: %s (adaptive HLS + Trickplay thumbnails enabled)", cfg.Media.FFmpegPath)
	} else {
		log.Printf("FFmpeg not found in PATH — video playback will use Direct Play fallback")
	}

	var serveErr error
	if cfg.Server.TLSCert != "" && cfg.Server.TLSKey != "" {
		serveErr = httpSrv.ListenAndServeTLS(cfg.Server.TLSCert, cfg.Server.TLSKey)
	} else {
		serveErr = httpSrv.ListenAndServe()
	}
	if serveErr != nil && serveErr != http.ErrServerClosed {
		log.Fatalf("server error: %v", serveErr)
	}
}
