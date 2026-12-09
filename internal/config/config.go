package config

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"

	"gopkg.in/yaml.v3"
)

type Config struct {
	Server     ServerConfig     `yaml:"server" json:"server"`
	Security   SecurityConfig   `yaml:"security" json:"security"`
	Storage    StorageConfig    `yaml:"storage" json:"storage"`
	Media      MediaConfig      `yaml:"media" json:"media"`
	Downloader DownloaderConfig `yaml:"downloader" json:"downloader"`
	Logging    LoggingConfig    `yaml:"logging" json:"logging"`
}

type ServerConfig struct {
	Host           string   `yaml:"host" json:"host"`
	Port           int      `yaml:"port" json:"port"`
	BaseURL        string   `yaml:"base_url" json:"baseUrl"`
	TrustedProxies []string `yaml:"trusted_proxies" json:"trustedProxies"`
	TLSCert        string   `yaml:"tls_cert" json:"tlsCert"`
	TLSKey         string   `yaml:"tls_key" json:"tlsKey"`
}

type SecurityConfig struct {
	SessionTTLHours       int  `yaml:"session_ttl_hours" json:"sessionTtlHours"`
	LoginRateLimitPerMin  int  `yaml:"login_rate_limit_per_min" json:"loginRateLimitPerMin"`
	ShareRateLimitPerMin  int  `yaml:"share_rate_limit_per_min" json:"shareRateLimitPerMin"`
	SecureCookiesOverride *bool `yaml:"secure_cookies" json:"secureCookies,omitempty"`
}

type StorageConfig struct {
	DataDir           string `yaml:"data_dir" json:"dataDir"`
	MaxUploadChunkMB  int64  `yaml:"max_upload_chunk_mb" json:"maxUploadChunkMb"`
	MaxEditableTextMB int64  `yaml:"max_editable_text_mb" json:"maxEditableTextMb"`
	MaxExtractSizeMB  int64  `yaml:"max_extract_size_mb" json:"maxExtractSizeMb"`
	MaxExtractFiles   int    `yaml:"max_extract_files" json:"maxExtractFiles"`
	TrashRetentionDay int    `yaml:"trash_retention_days" json:"trashRetentionDays"`
}

type MediaConfig struct {
	TranscodeEnabled        bool   `yaml:"transcode_enabled" json:"transcodeEnabled"`
	FFmpegPath              string `yaml:"ffmpeg_path" json:"ffmpegPath"`
	FFprobePath             string `yaml:"ffprobe_path" json:"ffprobePath"`
	HWAccel                 string `yaml:"hwaccel" json:"hwaccel"`
	SidecarSubtitles        bool   `yaml:"sidecar_subtitles" json:"sidecarSubtitles"`
	TrickplayEnabled        bool   `yaml:"trickplay_enabled" json:"trickplayEnabled"`
	MaxConcurrentTranscodes int    `yaml:"max_concurrent_transcodes" json:"maxConcurrentTranscodes"`
	TranscodeCacheMaxMB     int64  `yaml:"transcode_cache_max_mb" json:"transcodeCacheMaxMb"`
	TranscodeIdleTimeoutSec int    `yaml:"transcode_idle_timeout_sec" json:"transcodeIdleTimeoutSec"`
}

type DownloaderConfig struct {
	Enabled             bool   `yaml:"enabled" json:"enabled"`
	YtdlpPath           string `yaml:"ytdlp_path" json:"ytdlpPath"`
	BrowserPath         string `yaml:"browser_path" json:"browserPath"`
	MaxConcurrent       int    `yaml:"max_concurrent" json:"maxConcurrent"`
	MaxFileSizeMB       int64  `yaml:"max_file_size_mb" json:"maxFileSizeMb"`
	AllowPrivateIPs     bool   `yaml:"allow_private_ips" json:"allowPrivateIps"`
	ConcurrentFragments int    `yaml:"concurrent_fragments" json:"concurrentFragments"`
}

type LoggingConfig struct {
	Level string `yaml:"level" json:"level"`
}

func Default() *Config {
	return &Config{
		Server: ServerConfig{
			Host:           "127.0.0.1",
			Port:           8080,
			BaseURL:        "",
			TrustedProxies: []string{"127.0.0.1", "::1"},
		},
		Security: SecurityConfig{
			SessionTTLHours:      168, // 7 days
			LoginRateLimitPerMin: 5,
			ShareRateLimitPerMin: 10,
		},
		Storage: StorageConfig{
			DataDir:           "./data",
			MaxUploadChunkMB:  32,
			MaxEditableTextMB: 10,
			MaxExtractSizeMB:  65536, // 64 GB default cap (-1 = unlimited)
			MaxExtractFiles:   100000,
			TrashRetentionDay: 30,
		},
		Media: MediaConfig{
			TranscodeEnabled:        true,
			HWAccel:                 "auto",
			SidecarSubtitles:        true,
			TrickplayEnabled:        true,
			MaxConcurrentTranscodes: 2,
			TranscodeCacheMaxMB:     1024,
			TranscodeIdleTimeoutSec: 30,
		},
		Downloader: DownloaderConfig{
			Enabled:             true,
			MaxConcurrent:       3,
			MaxFileSizeMB:       10240, // 10 GB default cap
			AllowPrivateIPs:     false,
			ConcurrentFragments: 8,
		},
		Logging: LoggingConfig{
			Level: "info",
		},
	}
}

func Load(path string) (*Config, error) {
	cfg := Default()

	if path != "" {
		raw, err := os.ReadFile(path)
		if err != nil {
			if !os.IsNotExist(err) {
				return nil, fmt.Errorf("read config %s: %w", path, err)
			}
		} else {
			if err := yaml.Unmarshal(raw, cfg); err != nil {
				return nil, fmt.Errorf("parse config %s: %w", path, err)
			}
		}
	}

	applyEnvOverrides(cfg)
	cfg.Normalize()
	return cfg, nil
}

func applyEnvOverrides(cfg *Config) {
	if v := strings.TrimSpace(os.Getenv("FILGER_HOST")); v != "" {
		cfg.Server.Host = v
	}
	if v := strings.TrimSpace(os.Getenv("FILGER_PORT")); v != "" {
		if p, err := strconv.Atoi(v); err == nil && p > 0 && p <= 65535 {
			cfg.Server.Port = p
		}
	}
	if v := strings.TrimSpace(os.Getenv("FILGER_BASE_URL")); v != "" {
		cfg.Server.BaseURL = strings.TrimRight(v, "/")
	}
	if v := strings.TrimSpace(os.Getenv("FILGER_TRUSTED_PROXIES")); v != "" {
		parts := strings.Split(v, ",")
		proxies := make([]string, 0, len(parts))
		for _, p := range parts {
			if trimmed := strings.TrimSpace(p); trimmed != "" {
				proxies = append(proxies, trimmed)
			}
		}
		cfg.Server.TrustedProxies = proxies
	}
	if v := strings.TrimSpace(os.Getenv("FILGER_DATA_DIR")); v != "" {
		cfg.Storage.DataDir = v
	}
	if v := strings.TrimSpace(os.Getenv("FILGER_MAX_EXTRACT_SIZE_MB")); v != "" {
		if n, err := strconv.ParseInt(v, 10, 64); err == nil && (n == -1 || n > 0) {
			cfg.Storage.MaxExtractSizeMB = n
		}
	}
	if v := strings.TrimSpace(os.Getenv("FILGER_MAX_EXTRACT_FILES")); v != "" {
		if n, err := strconv.Atoi(v); err == nil && (n == -1 || n > 0) {
			cfg.Storage.MaxExtractFiles = n
		}
	}
	if v := strings.TrimSpace(os.Getenv("FILGER_HWACCEL")); v != "" {
		cfg.Media.HWAccel = strings.ToLower(v)
	}
	if v := strings.TrimSpace(os.Getenv("FILGER_TRANSCODE_ENABLED")); v != "" {
		if b, err := strconv.ParseBool(v); err == nil {
			cfg.Media.TranscodeEnabled = b
		}
	}
	if v := strings.TrimSpace(os.Getenv("FILGER_FFMPEG_PATH")); v != "" {
		cfg.Media.FFmpegPath = v
	}
	if v := strings.TrimSpace(os.Getenv("FILGER_FFPROBE_PATH")); v != "" {
		cfg.Media.FFprobePath = v
	}
	if v := strings.TrimSpace(os.Getenv("FILGER_YTDLP_PATH")); v != "" {
		cfg.Downloader.YtdlpPath = v
	}
	if v := strings.TrimSpace(os.Getenv("FILGER_BROWSER_PATH")); v != "" {
		cfg.Downloader.BrowserPath = v
	}
	if v := strings.TrimSpace(os.Getenv("FILGER_DOWNLOAD_MAX_CONCURRENT")); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n > 0 && n <= 16 {
			cfg.Downloader.MaxConcurrent = n
		}
	}
	if v := strings.TrimSpace(os.Getenv("FILGER_DOWNLOAD_ALLOW_PRIVATE_IPS")); v != "" {
		if b, err := strconv.ParseBool(v); err == nil {
			cfg.Downloader.AllowPrivateIPs = b
		}
	}
	if v := strings.TrimSpace(os.Getenv("FILGER_DOWNLOAD_CONCURRENT_FRAGMENTS")); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n >= 1 && n <= 16 {
			cfg.Downloader.ConcurrentFragments = n
		}
	}
}

func (c *Config) Normalize() {
	if c.Server.Host == "" {
		c.Server.Host = "127.0.0.1"
	}
	if c.Server.Port <= 0 {
		c.Server.Port = 8080
	}
	if c.Storage.DataDir == "" {
		c.Storage.DataDir = "./data"
	}
	if abs, err := filepath.Abs(c.Storage.DataDir); err == nil {
		c.Storage.DataDir = abs
	}
	if c.Storage.MaxUploadChunkMB <= 0 {
		c.Storage.MaxUploadChunkMB = 32
	}
	if c.Storage.MaxEditableTextMB <= 0 {
		c.Storage.MaxEditableTextMB = 10
	}
	if c.Storage.MaxExtractSizeMB == 0 {
		c.Storage.MaxExtractSizeMB = 65536
	}
	if c.Storage.MaxExtractFiles == 0 {
		c.Storage.MaxExtractFiles = 100000
	}
	if c.Storage.TrashRetentionDay <= 0 {
		c.Storage.TrashRetentionDay = 30
	}
	if c.Security.SessionTTLHours <= 0 {
		c.Security.SessionTTLHours = 168
	}
	if c.Security.LoginRateLimitPerMin <= 0 {
		c.Security.LoginRateLimitPerMin = 5
	}
	if c.Security.ShareRateLimitPerMin <= 0 {
		c.Security.ShareRateLimitPerMin = 10
	}
	if c.Media.MaxConcurrentTranscodes <= 0 {
		c.Media.MaxConcurrentTranscodes = 2
	}
	if c.Media.TranscodeCacheMaxMB <= 0 {
		c.Media.TranscodeCacheMaxMB = 1024
	}
	if c.Media.TranscodeIdleTimeoutSec <= 0 {
		c.Media.TranscodeIdleTimeoutSec = 30
	}
	if c.Media.HWAccel == "" {
		c.Media.HWAccel = "auto"
	}
	if c.Media.FFmpegPath == "" {
		if p, err := exec.LookPath("ffmpeg"); err == nil {
			c.Media.FFmpegPath = p
		}
	}
	if c.Media.FFprobePath == "" {
		if p, err := exec.LookPath("ffprobe"); err == nil {
			c.Media.FFprobePath = p
		}
	}
	if c.Downloader.MaxConcurrent <= 0 {
		c.Downloader.MaxConcurrent = 3
	}
	if c.Downloader.ConcurrentFragments <= 0 {
		c.Downloader.ConcurrentFragments = 8
	} else if c.Downloader.ConcurrentFragments > 16 {
		c.Downloader.ConcurrentFragments = 16
	}
	if c.Downloader.YtdlpPath == "" {
		managed := ManagedYtdlpPath(c.Storage.DataDir)
		if st, err := os.Stat(managed); err == nil && !st.IsDir() && st.Size() > 0 {
			c.Downloader.YtdlpPath = managed
		} else if p, err := exec.LookPath("yt-dlp"); err == nil {
			c.Downloader.YtdlpPath = p
		}
	}
}

// ManagedYtdlpPath returns the canonical path for Filger's self-managed yt-dlp binary inside data_dir/bin.
func ManagedYtdlpPath(dataDir string) string {
	name := "yt-dlp"
	if runtime.GOOS == "windows" {
		name = "yt-dlp.exe"
	}
	return filepath.Join(dataDir, "bin", name)
}

func (c *Config) EnsureDirs() error {
	dirs := []string{
		c.Storage.DataDir,
		filepath.Join(c.Storage.DataDir, "bin"),
		filepath.Join(c.Storage.DataDir, "uploads"),
		filepath.Join(c.Storage.DataDir, "downloads"),
		filepath.Join(c.Storage.DataDir, "trash"),
		filepath.Join(c.Storage.DataDir, "cache", "thumbs"),
		filepath.Join(c.Storage.DataDir, "cache", "probe"),
		filepath.Join(c.Storage.DataDir, "cache", "transcode"),
		filepath.Join(c.Storage.DataDir, "cache", "trickplay"),
	}
	for _, d := range dirs {
		if err := os.MkdirAll(d, 0o750); err != nil {
			return fmt.Errorf("create dir %s: %w", d, err)
		}
	}
	return nil
}

func (c *Config) DBPath() string {
	return filepath.Join(c.Storage.DataDir, "filger.db")
}
