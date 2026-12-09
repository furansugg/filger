package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/filger/filger/internal/archive"
	"github.com/filger/filger/internal/audit"
	filgerfs "github.com/filger/filger/internal/fs"
	"github.com/filger/filger/internal/trash"
)

func (s *Server) handleTrashList(w http.ResponseWriter, r *http.Request) {
	u := currentUser(r)
	mountID := r.URL.Query().Get("mount")
	items, err := s.trash.List(r.Context(), u, mountID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (s *Server) handleTrashMove(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Mount     string   `json:"mount"`
		Paths     []string `json:"paths"`
		Permanent bool     `json:"permanent"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if len(body.Paths) == 0 {
		writeError(w, http.StatusBadRequest, "no paths provided")
		return
	}

	u := currentUser(r)
	moved := make([]*trash.Item, 0, len(body.Paths))

	for _, vp := range body.Paths {
		m, ps, code, err := s.resolveMountAndPerm(r, body.Mount, vp)
		if err != nil {
			writeError(w, code, err.Error())
			return
		}
		if !ps.Delete {
			writeError(w, http.StatusForbidden, "delete permission denied for "+vp)
			return
		}
		if body.Permanent {
			absPath, cleanVirtual, serr := filgerfs.ResolveSafePath(m.RootPath, vp, m.FollowSymlinks)
			if serr != nil {
				writeError(w, mapFSError(serr), serr.Error())
				return
			}
			if cleanVirtual == "/" {
				writeError(w, http.StatusBadRequest, "cannot delete mount root")
				return
			}
			if rerr := os.RemoveAll(absPath); rerr != nil {
				writeError(w, http.StatusInternalServerError, rerr.Error())
				return
			}
			s.audit.Log(r.Context(), audit.Entry{
				UserID: u.ID, Username: u.Username, IPAddress: s.clientIP(r),
				Action: "delete_permanent", MountID: m.ID, TargetPath: cleanVirtual,
			})
			continue
		}

		item, terr := s.trash.MoveToTrash(r.Context(), m, vp, u.ID)
		if terr != nil {
			writeError(w, mapFSError(terr), terr.Error())
			return
		}
		moved = append(moved, item)
		s.audit.Log(r.Context(), audit.Entry{
			UserID: u.ID, Username: u.Username, IPAddress: s.clientIP(r),
			Action: "delete_trash", MountID: m.ID, TargetPath: item.OriginalRelPath,
		})
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"items":     moved,
		"permanent": body.Permanent,
	})
}

func (s *Server) handleTrashRestore(w http.ResponseWriter, r *http.Request) {
	var body struct {
		IDs []string `json:"ids"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	u := currentUser(r)
	restored := make([]string, 0, len(body.IDs))

	for _, id := range body.IDs {
		item, err := s.trash.Get(r.Context(), id)
		if err != nil {
			if errors.Is(err, trash.ErrTrashNotFound) {
				continue
			}
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		if u.Role != "admin" && item.DeletedBy != u.ID {
			writeError(w, http.StatusForbidden, "cannot restore another user's trashed item")
			return
		}
		m, ps, code, err := s.resolveMountAndPerm(r, item.MountID, item.OriginalRelPath)
		if err != nil {
			writeError(w, code, err.Error())
			return
		}
		if !ps.Write {
			writeError(w, http.StatusForbidden, "write permission denied on restore target")
			return
		}
		dstPath, err := s.trash.Restore(r.Context(), m, item)
		if err != nil {
			writeError(w, mapFSError(err), err.Error())
			return
		}
		restored = append(restored, dstPath)
		s.audit.Log(r.Context(), audit.Entry{
			UserID: u.ID, Username: u.Username, IPAddress: s.clientIP(r),
			Action: "trash_restore", MountID: m.ID, TargetPath: dstPath,
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"restored": restored})
}

func (s *Server) handleTrashDelete(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	u := currentUser(r)
	item, err := s.trash.Get(r.Context(), id)
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	if u.Role != "admin" && item.DeletedBy != u.ID {
		writeError(w, http.StatusForbidden, "forbidden")
		return
	}
	if err := s.trash.DeletePermanent(r.Context(), item); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.audit.Log(r.Context(), audit.Entry{
		UserID: u.ID, Username: u.Username, IPAddress: s.clientIP(r),
		Action: "delete_permanent", MountID: item.MountID, TargetPath: item.OriginalRelPath,
	})
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleTrashEmpty(w http.ResponseWriter, r *http.Request) {
	u := currentUser(r)
	mountID := r.URL.Query().Get("mount")
	n, err := s.trash.EmptyTrash(r.Context(), u, mountID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.audit.Log(r.Context(), audit.Entry{
		UserID: u.ID, Username: u.Username, IPAddress: s.clientIP(r),
		Action: "trash_empty", MountID: mountID, Details: fmt.Sprintf("%d item(s) purged", n),
	})
	writeJSON(w, http.StatusOK, map[string]any{"purged": n})
}

func (s *Server) handleArchiveList(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Mount    string `json:"mount"`
		Path     string `json:"path"`
		Password string `json:"password"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	m, ps, code, err := s.resolveMountAndPerm(r, body.Mount, body.Path)
	if err != nil {
		writeError(w, code, err.Error())
		return
	}
	if !ps.Read {
		writeError(w, http.StatusForbidden, "read permission denied")
		return
	}
	absPath, _, err := filgerfs.ResolveSafePath(m.RootPath, body.Path, m.FollowSymlinks)
	if err != nil {
		writeError(w, mapFSError(err), err.Error())
		return
	}
	serveArchiveList(w, r, absPath, body.Password)
}

func (s *Server) handleArchiveEntry(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Mount    string `json:"mount"`
		Path     string `json:"path"`
		Entry    string `json:"entry"`
		Password string `json:"password"`
		Mode     string `json:"mode"` // "download" | "preview" | "text"
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	m, ps, code, err := s.resolveMountAndPerm(r, body.Mount, body.Path)
	if err != nil {
		writeError(w, code, err.Error())
		return
	}
	if !ps.Read {
		writeError(w, http.StatusForbidden, "read permission denied")
		return
	}
	absPath, _, err := filgerfs.ResolveSafePath(m.RootPath, body.Path, m.FollowSymlinks)
	if err != nil {
		writeError(w, mapFSError(err), err.Error())
		return
	}
	serveArchiveEntry(w, r, absPath, body.Entry, body.Password, body.Mode)
}

func serveArchiveList(w http.ResponseWriter, r *http.Request, absPath, password string) {
	info, err := archive.InspectArchive(r.Context(), absPath, password)
	if err != nil {
		switch {
		case errors.Is(err, archive.ErrPasswordRequired):
			writeJSON(w, http.StatusLocked, map[string]any{
				"error":            "Archive is password-protected; enter the correct password to view contents",
				"passwordRequired": true,
			})
		case errors.Is(err, archive.ErrUnsupportedArchive):
			writeError(w, http.StatusUnsupportedMediaType, "Unsupported archive format (supported: .zip, .rar, .7z, .tar, .tar.gz, .tar.bz2, .tar.xz)")
		default:
			writeError(w, http.StatusBadRequest, err.Error())
		}
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"archive": info})
}

func serveArchiveEntry(w http.ResponseWriter, r *http.Request, absPath, entryPath, password, mode string) {
	if strings.TrimSpace(entryPath) == "" {
		writeError(w, http.StatusBadRequest, "entry path is required")
		return
	}
	mode = strings.ToLower(strings.TrimSpace(mode))
	if mode == "" {
		mode = "download"
	}

	rc, entry, err := archive.OpenEntry(r.Context(), absPath, entryPath, password)
	if err != nil {
		switch {
		case errors.Is(err, archive.ErrPasswordRequired):
			writeJSON(w, http.StatusLocked, map[string]any{
				"error":            "Archive password required or incorrect",
				"passwordRequired": true,
			})
		case errors.Is(err, archive.ErrEntryEncrypted):
			writeError(w, http.StatusUnprocessableEntity, err.Error())
		case errors.Is(err, archive.ErrEntryNotFound):
			writeError(w, http.StatusNotFound, err.Error())
		case errors.Is(err, archive.ErrEntryIsDir):
			writeError(w, http.StatusBadRequest, err.Error())
		default:
			writeError(w, http.StatusBadRequest, err.Error())
		}
		return
	}
	defer rc.Close()

	maxBytes := int64(archive.MaxEntryStreamBytes)
	if mode == "text" {
		maxBytes = int64(archive.MaxTextPreviewBytes)
	}
	if entry.Size > maxBytes {
		writeError(w, http.StatusRequestEntityTooLarge, fmt.Sprintf("entry exceeds preview/stream safety limit (%d MB)", maxBytes/(1024*1024)))
		return
	}

	// Probe first chunk before sending 200 OK so encrypted RAR/7z data-level password errors
	// still return clean JSON 423 Locked instead of a truncated 200 stream.
	head := make([]byte, 4096)
	n, readErr := io.ReadFull(rc, head)
	if readErr != nil && !errors.Is(readErr, io.EOF) && !errors.Is(readErr, io.ErrUnexpectedEOF) {
		msg := strings.ToLower(readErr.Error())
		if strings.Contains(msg, "password") || strings.Contains(msg, "encrypt") || strings.Contains(msg, "decrypt") || strings.Contains(msg, "checksum") {
			writeJSON(w, http.StatusLocked, map[string]any{
				"error":            "Archive password required or incorrect",
				"passwordRequired": true,
			})
			return
		}
		writeError(w, http.StatusBadRequest, readErr.Error())
		return
	}
	head = head[:n]

	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Security-Policy", "sandbox")

	if mode == "text" {
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	} else {
		mt := filgerfs.DetectMime(entry.Name, false)
		w.Header().Set("Content-Type", mt)
		if mode == "download" || filgerfs.IsDangerousInlineExt(entry.Ext) {
			disp := mime.FormatMediaType("attachment", map[string]string{"filename": entry.Name})
			if disp == "" {
				disp = fmt.Sprintf(`attachment; filename="%s"`, url.PathEscape(entry.Name))
			}
			w.Header().Set("Content-Disposition", disp)
		} else {
			disp := mime.FormatMediaType("inline", map[string]string{"filename": entry.Name})
			if disp != "" {
				w.Header().Set("Content-Disposition", disp)
			}
		}
	}

	w.WriteHeader(http.StatusOK)
	if len(head) > 0 {
		_, _ = w.Write(head)
	}
	if !errors.Is(readErr, io.EOF) && !errors.Is(readErr, io.ErrUnexpectedEOF) {
		rem := maxBytes - int64(len(head))
		if rem > 0 {
			_, _ = io.Copy(w, io.LimitReader(rc, rem))
		}
	}
}

func (s *Server) handleArchiveCompress(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Mount       string   `json:"mount"`
		Paths       []string `json:"paths"`
		TargetDir   string   `json:"targetDir"`
		ArchiveName string   `json:"archiveName"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if len(body.Paths) == 0 {
		writeError(w, http.StatusBadRequest, "no paths selected")
		return
	}
	if body.TargetDir == "" {
		body.TargetDir = path.Dir(body.Paths[0])
	}
	m, dstPerm, code, err := s.resolveMountAndPerm(r, body.Mount, body.TargetDir)
	if err != nil {
		writeError(w, code, err.Error())
		return
	}
	if !dstPerm.Write {
		writeError(w, http.StatusForbidden, "write permission denied on target directory")
		return
	}
	for _, vp := range body.Paths {
		_, ps, scode, serr := s.resolveMountAndPerm(r, body.Mount, vp)
		if serr != nil {
			writeError(w, scode, serr.Error())
			return
		}
		if !ps.Read {
			writeError(w, http.StatusForbidden, "read permission denied for "+vp)
			return
		}
	}

	u := currentUser(r)
	ip := s.clientIP(r)
	name := strings.TrimSpace(body.ArchiveName)
	if name == "" {
		name = "archive.zip"
	}
	job := s.jobs.Start(u.ID, "compress", "Compressing "+name)

	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Minute)
		defer cancel()
		outPath, cerr := archive.CompressToZip(ctx, m.RootPath, body.Paths, body.TargetDir, name, m.FollowSymlinks, func(done, total int) {
			pct := (done * 100) / max(1, total)
			s.jobs.UpdateProgress(job.ID, pct, fmt.Sprintf("%d / %d files", done, total))
		})
		if cerr != nil {
			s.jobs.Fail(job.ID, cerr.Error())
			return
		}
		s.jobs.Complete(job.ID, outPath, "Archive created: "+path.Base(outPath))
		s.audit.Log(context.Background(), audit.Entry{
			UserID: u.ID, Username: u.Username, IPAddress: ip,
			Action: "archive_compress", MountID: m.ID, TargetPath: outPath,
		})
	}()

	writeJSON(w, http.StatusAccepted, map[string]any{"job": job})
}

func (s *Server) handleArchiveExtract(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Mount     string `json:"mount"`
		Path      string `json:"path"`
		TargetDir string `json:"targetDir"`
		Subfolder bool   `json:"subfolder"`
		Password  string `json:"password"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if body.TargetDir == "" {
		body.TargetDir = path.Dir(body.Path)
	}
	if body.Subfolder {
		stem := archive.TrimArchiveStem(path.Base(body.Path))
		if stem != "" {
			body.TargetDir = path.Join(body.TargetDir, stem)
		}
	}

	m, srcPerm, code, err := s.resolveMountAndPerm(r, body.Mount, body.Path)
	if err != nil {
		writeError(w, code, err.Error())
		return
	}
	if !srcPerm.Read || !srcPerm.Extract {
		writeError(w, http.StatusForbidden, "extract permission denied")
		return
	}
	_, dstPerm, dcode, derr := s.resolveMountAndPerm(r, body.Mount, body.TargetDir)
	if derr != nil {
		writeError(w, dcode, derr.Error())
		return
	}
	if !dstPerm.Write {
		writeError(w, http.StatusForbidden, "write permission denied on extraction target")
		return
	}

	u := currentUser(r)
	ip := s.clientIP(r)
	job := s.jobs.Start(u.ID, "extract", "Extracting "+path.Base(body.Path))

	var maxExtractBytes int64
	if s.cfg.Storage.MaxExtractSizeMB < 0 {
		maxExtractBytes = -1
	} else {
		maxExtractBytes = s.cfg.Storage.MaxExtractSizeMB * 1024 * 1024
	}
	limits := archive.ExtractLimits{
		MaxTotalBytes:         maxExtractBytes,
		MaxFiles:              s.cfg.Storage.MaxExtractFiles,
		AllowArchiveSizeFloor: s.cfg.Storage.MaxExtractSizeMB >= 65536,
	}

	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Minute)
		defer cancel()
		count, eerr := archive.ExtractArchive(ctx, m.RootPath, body.Path, body.TargetDir, body.Password, m.FollowSymlinks, limits, func(done, total int) {
			pct := (done * 100) / max(1, total)
			s.jobs.UpdateProgress(job.ID, pct, fmt.Sprintf("%d / %d entries", done, total))
		})
		if eerr != nil {
			s.jobs.Fail(job.ID, eerr.Error())
			s.audit.Log(context.Background(), audit.Entry{
				UserID: u.ID, Username: u.Username, IPAddress: ip,
				Action: "archive_extract", MountID: m.ID, TargetPath: body.Path, Status: "denied", Details: eerr.Error(),
			})
			return
		}
		s.jobs.Complete(job.ID, body.TargetDir, fmt.Sprintf("Extracted %d file(s)", count))
		s.audit.Log(context.Background(), audit.Entry{
			UserID: u.ID, Username: u.Username, IPAddress: ip,
			Action: "archive_extract", MountID: m.ID, TargetPath: body.TargetDir, Details: fmt.Sprintf("%d files", count),
		})
	}()

	writeJSON(w, http.StatusAccepted, map[string]any{"job": job})
}

func (s *Server) handleJobsList(w http.ResponseWriter, r *http.Request) {
	u := currentUser(r)
	writeJSON(w, http.StatusOK, map[string]any{"jobs": s.jobs.ListForUser(u.ID)})
}

func (s *Server) handleEventsSSE(w http.ResponseWriter, r *http.Request) {
	flusher, ok := w.(http.Flusher)
	if !ok {
		writeError(w, http.StatusInternalServerError, "streaming unsupported")
		return
	}
	u := currentUser(r)
	w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache, no-transform")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("Content-Encoding", "identity")
	w.Header().Set("X-Accel-Buffering", "no")

	ch := s.jobs.Subscribe(u.ID)
	defer s.jobs.Unsubscribe(u.ID, ch)

	dlCh := s.downloads.Subscribe(u.ID)
	defer s.downloads.Unsubscribe(u.ID, dlCh)

	// Send 2 KB comment padding to immediately flush buffering reverse proxies (Nginx/Cloudflare/OpenLiteSpeed).
	_, _ = fmt.Fprintf(w, ": %s\nevent: connected\ndata: {\"ok\":true}\n\n", strings.Repeat(" ", 2048))
	flusher.Flush()

	ping := time.NewTicker(15 * time.Second)
	defer ping.Stop()

	for {
		select {
		case <-r.Context().Done():
			return
		case <-ping.C:
			_, _ = fmt.Fprintf(w, ": ping\n\n")
			flusher.Flush()
		case job, ok := <-ch:
			if !ok {
				return
			}
			b, _ := json.Marshal(job)
			_, _ = fmt.Fprintf(w, "event: job\ndata: %s\n\n", b)
			flusher.Flush()
		case dl, ok := <-dlCh:
			if !ok {
				return
			}
			b, _ := json.Marshal(dl)
			_, _ = fmt.Fprintf(w, "event: download\ndata: %s\n\n", b)
			flusher.Flush()
		}
	}
}
