package server

import (
	"context"
	"crypto/rand"
	"io/fs"
	"net"
	"net/http"
	"path/filepath"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"

	"github.com/filger/filger/internal/audit"
	"github.com/filger/filger/internal/auth"
	"github.com/filger/filger/internal/config"
	"github.com/filger/filger/internal/db"
	"github.com/filger/filger/internal/downloader"
	filgerfs "github.com/filger/filger/internal/fs"
	"github.com/filger/filger/internal/jobs"
	"github.com/filger/filger/internal/media"
	"github.com/filger/filger/internal/share"
	"github.com/filger/filger/internal/trash"
	"github.com/filger/filger/internal/vpsbrowser"
)

type Server struct {
	cfg          *config.Config
	db           *db.DB
	auth         *auth.Service
	audit        *audit.Logger
	uploads      *filgerfs.UploadManager
	trash        *trash.Service
	shares       *share.Service
	thumbs       *media.ThumbService
	trickplay    *media.TrickplayService
	transcode    *media.Engine
	downloads    *downloader.Manager
	vpsBrowser   *vpsbrowser.Manager
	jobs         *jobs.Manager
	loginLimiter *auth.RateLimiter
	shareLimiter *auth.RateLimiter
	trustedCIDRs []*net.IPNet
	trustedIPs   map[string]struct{}
	shareHMACKey []byte
	webFS        fs.FS
	router       chi.Router
	stopBg       chan struct{}
}

func New(cfg *config.Config, database *db.DB, webFS fs.FS) *Server {
	hmacKey := make([]byte, 32)
	_, _ = rand.Read(hmacKey)

	s := &Server{
		cfg:          cfg,
		db:           database,
		auth:         auth.NewService(database.DB, cfg.Security.SessionTTLHours),
		audit:        audit.New(database.DB),
		uploads:      filgerfs.NewUploadManager(filepath.Join(cfg.Storage.DataDir, "uploads"), cfg.Storage.MaxUploadChunkMB),
		trash:        trash.NewService(database.DB, filepath.Join(cfg.Storage.DataDir, "trash"), cfg.Storage.TrashRetentionDay),
		shares:       share.NewService(database.DB),
		thumbs:       media.NewThumbService(filepath.Join(cfg.Storage.DataDir, "cache", "thumbs"), cfg.Media.FFmpegPath),
		trickplay:    media.NewTrickplayService(filepath.Join(cfg.Storage.DataDir, "cache", "trickplay"), cfg.Media.FFmpegPath, cfg.Media.TrickplayEnabled),
		transcode: media.NewEngine(media.EngineConfig{
			Enabled:                 cfg.Media.TranscodeEnabled,
			FFmpegPath:              cfg.Media.FFmpegPath,
			FFprobePath:             cfg.Media.FFprobePath,
			HWAccel:                 cfg.Media.HWAccel,
			ProbeCacheDir:           filepath.Join(cfg.Storage.DataDir, "cache", "probe"),
			HLSCacheDir:             filepath.Join(cfg.Storage.DataDir, "cache", "transcode"),
			MaxConcurrentTranscodes: cfg.Media.MaxConcurrentTranscodes,
			CacheMaxMB:              cfg.Media.TranscodeCacheMaxMB,
			IdleTimeoutSec:          cfg.Media.TranscodeIdleTimeoutSec,
			SidecarSubtitles:        cfg.Media.SidecarSubtitles,
			TrickplayEnabled:        cfg.Media.TrickplayEnabled,
		}),
		jobs:         jobs.NewManager(),
		loginLimiter: auth.NewRateLimiter(cfg.Security.LoginRateLimitPerMin, time.Minute),
		shareLimiter: auth.NewRateLimiter(cfg.Security.ShareRateLimitPerMin, time.Minute),
		trustedIPs:   make(map[string]struct{}),
		shareHMACKey: hmacKey,
		webFS:        webFS,
		stopBg:       make(chan struct{}),
	}

	for _, entry := range cfg.Server.TrustedProxies {
		entry = strings.TrimSpace(entry)
		if entry == "" {
			continue
		}
		if strings.Contains(entry, "/") {
			if _, cidr, err := net.ParseCIDR(entry); err == nil {
				s.trustedCIDRs = append(s.trustedCIDRs, cidr)
			}
		} else if ip := net.ParseIP(entry); ip != nil {
			s.trustedIPs[ip.String()] = struct{}{}
		}
	}

	s.downloads = downloader.NewManager(database.DB, downloader.ManagerConfig{
		Enabled:             cfg.Downloader.Enabled,
		StagingDir:          filepath.Join(cfg.Storage.DataDir, "downloads"),
		ManagedBinDir:       filepath.Join(cfg.Storage.DataDir, "bin"),
		FFmpegPath:          cfg.Media.FFmpegPath,
		FFprobePath:         cfg.Media.FFprobePath,
		YtdlpPath:           cfg.Downloader.YtdlpPath,
		MaxConcurrent:       cfg.Downloader.MaxConcurrent,
		MaxFileSizeMB:       cfg.Downloader.MaxFileSizeMB,
		AllowPrivateIPs:     cfg.Downloader.AllowPrivateIPs,
		ConcurrentFragments: cfg.Downloader.ConcurrentFragments,
		ResolveMount: func(ctx context.Context, mountID string) (string, bool, error) {
			m, err := s.auth.GetMount(ctx, mountID)
			if err != nil {
				return "", false, err
			}
			return m.RootPath, m.FollowSymlinks, nil
		},
		OnTaskFinished: func(t downloader.Task) {
			status := "ok"
			action := "download_done"
			details := t.ResolvedEngine
			if t.Status == downloader.StatusFailed {
				status = "error"
				action = "download_failed"
				details = t.Error
			}
			target := t.ResultPath
			if target == "" {
				target = t.TargetDir
			}
			s.audit.Log(context.Background(), audit.Entry{
				UserID:     t.UserID,
				Action:     action,
				MountID:    t.MountID,
				TargetPath: target,
				Status:     status,
				Details:    details,
			})
		},
	})

	s.vpsBrowser = vpsbrowser.NewManager(vpsbrowser.ManagerConfig{
		BrowserPath:     cfg.Downloader.BrowserPath,
		ProfileBaseDir:  filepath.Join(cfg.Storage.DataDir, "cache", "vpsbrowser"),
		AllowPrivateIPs: cfg.Downloader.AllowPrivateIPs,
	})

	s.router = s.buildRouter()
	go s.maintenanceLoop()
	return s
}

func (s *Server) Close() {
	select {
	case <-s.stopBg:
	default:
		close(s.stopBg)
	}
	if s.transcode != nil {
		s.transcode.Close()
	}
	if s.downloads != nil {
		s.downloads.Close()
	}
	if s.vpsBrowser != nil {
		s.vpsBrowser.Close()
	}
}

func (s *Server) Handler() http.Handler {
	return s.router
}

func (s *Server) maintenanceLoop() {
	ticker := time.NewTicker(30 * time.Minute)
	defer ticker.Stop()
	for {
		select {
		case <-s.stopBg:
			return
		case <-ticker.C:
			s.uploads.CleanupStale(24 * time.Hour)
		}
	}
}

func (s *Server) buildRouter() chi.Router {
	r := chi.NewRouter()
	r.Use(middleware.Recoverer)
	r.Use(s.securityHeaders)
	r.Use(s.extensionCORS)

	r.Get("/api/v1/health", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{"status": "ok"})
	})

	// Unauthenticated auth & setup routes
	r.Route("/api/v1/auth", func(r chi.Router) {
		r.Get("/setup-status", s.handleSetupStatus)
		r.Post("/setup", s.handleInitialSetup)
		r.Post("/login", s.handleLogin)

		r.Group(func(r chi.Router) {
			r.Use(s.requireAuth)
			r.Post("/logout", s.handleLogout)
			r.Post("/logout-all", s.handleLogoutAll)
			r.Get("/me", s.handleMe)
			r.Put("/password", s.handleChangePassword)
			r.Get("/tokens", s.handleListAPITokens)
			r.Post("/tokens", s.handleCreateAPIToken)
			r.Delete("/tokens/{id}", s.handleDeleteAPIToken)
		})
	})

	// Public Share routes (no user session required)
	r.Route("/api/v1/public/shares/{token}", func(r chi.Router) {
		r.Get("/", s.handlePublicShareInfo)
		r.Post("/unlock", s.handlePublicShareUnlock)
		r.Get("/list", s.handlePublicShareList)
		r.Get("/raw", s.handlePublicShareRaw)
		r.Get("/thumb", s.handlePublicShareThumb)
		r.Get("/zip", s.handlePublicShareZip)
		r.Get("/video/info", s.handlePublicShareVideoInfo)
		r.Get("/video/trickplay", s.handlePublicShareTrickplay)
		r.Get("/video/trickplay/{key}/sprite.jpg", s.handlePublicShareTrickplaySprite)
		r.Get("/video/subtitles", s.handlePublicShareSubtitle)
		r.Get("/video/font", s.handlePublicShareFont)
		r.Get("/video/hls/{quality}/index.m3u8", s.handlePublicShareHLSPlaylist)
		r.Get("/video/hls/{quality}/{seg}", s.handlePublicShareHLSSegment)
		r.Post("/video/stop", s.handlePublicShareVideoStop)
		r.Post("/archive/list", s.handlePublicShareArchiveList)
		r.Post("/archive/entry", s.handlePublicShareArchiveEntry)
	})

	// Authenticated API routes
	r.Group(func(r chi.Router) {
		r.Use(s.requireAuth)

		r.Get("/api/v1/mounts", s.handleListMounts)

		r.Route("/api/v1/fs", func(r chi.Router) {
			r.Get("/list", s.handleFSList)
			r.Get("/tree", s.handleFSTree)
			r.Get("/stat", s.handleFSStat)
			r.Get("/search", s.handleFSSearch)
			r.Get("/raw", s.handleFSRaw)
			r.Get("/thumb", s.handleFSThumb)
			r.Get("/text", s.handleFSReadText)
			r.Put("/text", s.handleFSWriteText)
			r.Post("/mkdir", s.handleFSMkdir)
			r.Post("/touch", s.handleFSTouch)
			r.Post("/rename", s.handleFSRename)
			r.Post("/copy", s.handleFSCopy)
			r.Post("/move", s.handleFSMove)
			r.Post("/download-zip", s.handleFSDownloadZip)

			r.Post("/upload", s.handleFSUploadDirect)
			r.Post("/upload/init", s.handleFSUploadInit)
			r.Patch("/upload/{id}", s.handleFSUploadChunk)
			r.Post("/upload/{id}/complete", s.handleFSUploadComplete)
			r.Delete("/upload/{id}", s.handleFSUploadCancel)
		})

		r.Route("/api/v1/media/video", func(r chi.Router) {
			r.Get("/info", s.handleVideoInfo)
			r.Get("/trickplay", s.handleVideoTrickplay)
			r.Get("/trickplay/{key}/sprite.jpg", s.handleVideoTrickplaySprite)
			r.Get("/subtitles", s.handleVideoSubtitle)
			r.Get("/font", s.handleVideoFont)
			r.Get("/fonts", s.handleVideoDiscoverFonts)
			r.Get("/hls/{quality}/index.m3u8", s.handleVideoHLSPlaylist)
			r.Get("/hls/{quality}/{seg}", s.handleVideoHLSSegment)
			r.Post("/stop", s.handleVideoStop)
		})

		r.Route("/api/v1/archive", func(r chi.Router) {
			r.Post("/list", s.handleArchiveList)
			r.Post("/entry", s.handleArchiveEntry)
			r.Post("/compress", s.handleArchiveCompress)
			r.Post("/extract", s.handleArchiveExtract)
		})

		r.Route("/api/v1/trash", func(r chi.Router) {
			r.Get("/", s.handleTrashList)
			r.Post("/move", s.handleTrashMove)
			r.Post("/restore", s.handleTrashRestore)
			r.Delete("/{id}", s.handleTrashDelete)
			r.Delete("/", s.handleTrashEmpty)
		})

		r.Route("/api/v1/shares", func(r chi.Router) {
			r.Get("/", s.handleShareList)
			r.Post("/", s.handleShareCreate)
			r.Delete("/{id}", s.handleShareRevoke)
		})

		r.Route("/api/v1/downloads", func(r chi.Router) {
			r.Get("/status", s.handleDownloadsStatus)
			r.Get("/extension.zip", s.handleDownloadsExtensionZip)
			r.Post("/probe", s.handleDownloadsProbe)
			r.Post("/install-ytdlp", s.handleDownloadsInstallYtdlp)
			r.Get("/", s.handleDownloadsList)
			r.Post("/", s.handleDownloadsCreate)
			r.Delete("/", s.handleDownloadsClear)
			r.Post("/{id}/pause", s.handleDownloadsPause)
			r.Post("/{id}/resume", s.handleDownloadsResume)
			r.Post("/{id}/cancel", s.handleDownloadsCancel)
			r.Post("/{id}/retry", s.handleDownloadsRetry)
			r.Delete("/{id}", s.handleDownloadsDelete)
		})

		r.Route("/api/v1/vps-browser", func(r chi.Router) {
			r.Get("/status", s.handleVPSBrowserStatus)
			r.Post("/start", s.handleVPSBrowserStart)
			r.Delete("/session", s.handleVPSBrowserStop)
			r.Post("/navigate", s.handleVPSBrowserNavigate)
			r.Post("/input", s.handleVPSBrowserInput)
			r.Post("/settings", s.handleVPSBrowserSettings)
			r.Post("/clear-media", s.handleVPSBrowserClearMedia)
			r.Get("/frame", s.handleVPSBrowserFrame)
			r.Get("/media", s.handleVPSBrowserMedia)
			r.Post("/download", s.handleVPSBrowserDownload)
		})

		r.Get("/api/v1/jobs", s.handleJobsList)
		r.Get("/api/v1/events", s.handleEventsSSE)

		// Admin-only routes
		r.Route("/api/v1/admin", func(r chi.Router) {
			r.Use(s.requireAdmin)
			r.Get("/mounts", s.handleAdminListMounts)
			r.Post("/mounts", s.handleAdminCreateMount)
			r.Put("/mounts/{id}", s.handleAdminUpdateMount)
			r.Delete("/mounts/{id}", s.handleAdminDeleteMount)

			r.Get("/users", s.handleAdminListUsers)
			r.Post("/users", s.handleAdminCreateUser)
			r.Put("/users/{id}", s.handleAdminUpdateUser)
			r.Delete("/users/{id}", s.handleAdminDeleteUser)

			r.Get("/permissions", s.handleAdminListPermissions)
			r.Post("/permissions", s.handleAdminUpsertPermission)
			r.Delete("/permissions/{id}", s.handleAdminDeletePermission)

			r.Get("/audit-logs", s.handleAdminAuditLogs)
			r.Get("/network-info", s.handleAdminNetworkInfo)
		})
	})

	// Embedded Frontend SPA handler
	if s.webFS != nil {
		r.NotFound(s.handleSPA)
	}

	return r
}
