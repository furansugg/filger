package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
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
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if body.TargetDir == "" {
		body.TargetDir = path.Dir(body.Path)
	}
	if body.Subfolder {
		stem := strings.TrimSuffix(path.Base(body.Path), path.Ext(body.Path))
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

	limits := archive.ExtractLimits{
		MaxTotalBytes: s.cfg.Storage.MaxExtractSizeMB * 1024 * 1024,
		MaxFiles:      s.cfg.Storage.MaxExtractFiles,
	}

	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Minute)
		defer cancel()
		count, eerr := archive.ExtractZip(ctx, m.RootPath, body.Path, body.TargetDir, m.FollowSymlinks, limits, func(done, total int) {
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
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")

	ch := s.jobs.Subscribe(u.ID)
	defer s.jobs.Unsubscribe(u.ID, ch)

	_, _ = fmt.Fprintf(w, "event: connected\ndata: {\"ok\":true}\n\n")
	flusher.Flush()

	ping := time.NewTicker(25 * time.Second)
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
		}
	}
}
