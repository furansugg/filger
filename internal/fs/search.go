package fs

import (
	"context"
	"io/fs"
	"path/filepath"
	"strings"
	"time"
)

type SearchOptions struct {
	Query      string
	Category   string
	MaxResults int
	MinSize    int64
	MaxSize    int64
	ShowHidden bool
}

type SearchResult struct {
	MountID   string    `json:"mountId"`
	MountName string    `json:"mountName"`
	Entry     FileEntry `json:"entry"`
}

func Search(
	ctx context.Context,
	mountID, mountName, mountRoot, startVirtual string,
	followSymlinks bool,
	canRead func(virtualPath string) bool,
	opts SearchOptions,
) ([]SearchResult, error) {
	if opts.MaxResults <= 0 || opts.MaxResults > 300 {
		opts.MaxResults = 150
	}
	absStart, cleanStart, err := ResolveSafePath(mountRoot, startVirtual, followSymlinks)
	if err != nil {
		return nil, err
	}
	queryLower := strings.ToLower(strings.TrimSpace(opts.Query))
	catFilter := strings.ToLower(strings.TrimSpace(opts.Category))

	results := make([]SearchResult, 0, 32)
	stopErr := fs.SkipAll

	walkErr := filepath.WalkDir(absStart, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		default:
		}

		if p == absStart {
			return nil
		}

		name := d.Name()
		if strings.EqualFold(name, TrashDirName) {
			if d.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		hidden := IsHidden(name, p)
		if hidden && !opts.ShowHidden {
			if d.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}

		rel, rerr := filepath.Rel(absStart, p)
		if rerr != nil {
			return nil
		}
		relSlash := filepath.ToSlash(rel)
		var vPath string
		if cleanStart == "/" {
			vPath = "/" + relSlash
		} else {
			vPath = cleanStart + "/" + relSlash
		}

		if canRead != nil && !canRead(vPath) {
			if d.IsDir() {
				return nil
			}
			return nil
		}

		isDir := d.IsDir()
		ext := ""
		if !isDir {
			ext = strings.ToLower(filepath.Ext(name))
		}
		mt := DetectMime(name, isDir)
		cat := DetectCategory(isDir, ext, mt)

		if catFilter != "" && catFilter != "all" && cat != catFilter {
			return nil
		}
		if queryLower != "" && !strings.Contains(strings.ToLower(name), queryLower) {
			return nil
		}

		info, ierr := d.Info()
		if ierr != nil {
			return nil
		}
		sz := info.Size()
		if isDir {
			sz = 0
		}
		if opts.MinSize > 0 && sz < opts.MinSize {
			return nil
		}
		if opts.MaxSize > 0 && sz > opts.MaxSize {
			return nil
		}

		results = append(results, SearchResult{
			MountID:   mountID,
			MountName: mountName,
			Entry: FileEntry{
				Name:     name,
				Path:     vPath,
				IsDir:    isDir,
				Size:     sz,
				ModTime:  info.ModTime().UTC().Format(time.RFC3339),
				MimeType: mt,
				Category: cat,
				Ext:      ext,
				IsHidden: hidden,
			},
		})
		if len(results) >= opts.MaxResults {
			return stopErr
		}
		return nil
	})

	if walkErr != nil && walkErr != stopErr && walkErr != context.DeadlineExceeded && walkErr != context.Canceled {
		return nil, walkErr
	}
	return results, nil
}
