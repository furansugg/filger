package server

import (
	"context"
	"errors"
	"fmt"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/filger/filger/internal/archive"
	"github.com/filger/filger/internal/audit"
	"github.com/filger/filger/internal/auth"
	filgerfs "github.com/filger/filger/internal/fs"
)

type MountWithStats struct {
	auth.Mount
	Disk        filgerfs.DiskStats `json:"disk"`
	Permissions auth.PermissionSet `json:"permissions"`
}

func (s *Server) handleListMounts(w http.ResponseWriter, r *http.Request) {
	u := currentUser(r)
	mounts, err := s.auth.ListAccessibleMounts(r.Context(), u)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	out := make([]MountWithStats, 0, len(mounts))
	for _, m := range mounts {
		ps, _ := s.auth.ResolvePermissions(r.Context(), u, &m, "/")
		// Do not leak host OS absolute path to non-admin users.
		pub := m
		if u.Role != "admin" {
			pub.RootPath = ""
		}
		out = append(out, MountWithStats{
			Mount:       pub,
			Disk:        filgerfs.GetDiskStats(m.RootPath),
			Permissions: ps,
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"mounts": out})
}

func (s *Server) resolveMountAndPerm(r *http.Request, mountID, virtualPath string) (*auth.Mount, auth.PermissionSet, int, error) {
	u := currentUser(r)
	m, err := s.auth.GetMount(r.Context(), mountID)
	if err != nil {
		if errors.Is(err, auth.ErrMountNotFound) {
			return nil, auth.PermissionSet{}, http.StatusNotFound, err
		}
		return nil, auth.PermissionSet{}, http.StatusInternalServerError, err
	}
	ps, err := s.auth.ResolvePermissions(r.Context(), u, m, virtualPath)
	if err != nil {
		return nil, auth.PermissionSet{}, http.StatusInternalServerError, err
	}
	return m, ps, http.StatusOK, nil
}

func mapFSError(err error) int {
	switch {
	case errors.Is(err, filgerfs.ErrPathEscape), errors.Is(err, filgerfs.ErrSymlinkBlocked), errors.Is(err, filgerfs.ErrTrashReserved):
		return http.StatusForbidden
	case errors.Is(err, filgerfs.ErrInvalidName), errors.Is(err, filgerfs.ErrSelfRecursion), errors.Is(err, filgerfs.ErrBinaryFile):
		return http.StatusBadRequest
	case errors.Is(err, filgerfs.ErrConflict), errors.Is(err, filgerfs.ErrETagMismatch):
		return http.StatusConflict
	case errors.Is(err, filgerfs.ErrFileTooLarge), errors.Is(err, filgerfs.ErrChunkTooLarge):
		return http.StatusRequestEntityTooLarge
	case os.IsNotExist(err):
		return http.StatusNotFound
	default:
		return http.StatusInternalServerError
	}
}

func (s *Server) handleFSList(w http.ResponseWriter, r *http.Request) {
	mountID := r.URL.Query().Get("mount")
	vPath := r.URL.Query().Get("path")
	if vPath == "" {
		vPath = "/"
	}
	showHidden := r.URL.Query().Get("showHidden") == "1" || r.URL.Query().Get("showHidden") == "true"
	sortBy := r.URL.Query().Get("sortBy")
	sortDir := r.URL.Query().Get("sortDir")

	m, ps, code, err := s.resolveMountAndPerm(r, mountID, vPath)
	if err != nil {
		writeError(w, code, err.Error())
		return
	}
	u := currentUser(r)

	// If user does not have root read on this mount, check if they have readable descendant subpaths when browsing "/".
	if !ps.Read {
		if auth.NormalizeSubpath(vPath) == "/" && u.Role != "admin" {
			subs, serr := s.auth.ListReadableSubpaths(r.Context(), u, m.ID)
			if serr == nil && len(subs) > 0 {
				virtualEntries := make([]filgerfs.FileEntry, 0, len(subs))
				for _, sub := range subs {
					if fe, ferr := filgerfs.StatEntry(m.RootPath, sub, m.FollowSymlinks); ferr == nil {
						virtualEntries = append(virtualEntries, *fe)
					}
				}
				writeJSON(w, http.StatusOK, map[string]any{
					"mountId":     m.ID,
					"path":        "/",
					"entries":     virtualEntries,
					"permissions": ps,
				})
				return
			}
		}
		writeError(w, http.StatusForbidden, "read permission denied")
		return
	}

	entries, cleanPath, err := filgerfs.ListDir(m.RootPath, vPath, m.FollowSymlinks, showHidden, sortBy, sortDir)
	if err != nil {
		writeError(w, mapFSError(err), err.Error())
		return
	}

	// Filter entries if non-admin user has narrower deny rules beneath this path.
	if u.Role != "admin" {
		filtered := make([]filgerfs.FileEntry, 0, len(entries))
		for _, e := range entries {
			if eps, eerr := s.auth.ResolvePermissions(r.Context(), u, m, e.Path); eerr == nil && eps.Read {
				filtered = append(filtered, e)
			}
		}
		entries = filtered
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"mountId":     m.ID,
		"path":        cleanPath,
		"entries":     entries,
		"permissions": ps,
	})
}

func (s *Server) handleFSTree(w http.ResponseWriter, r *http.Request) {
	mountID := r.URL.Query().Get("mount")
	vPath := r.URL.Query().Get("path")
	if vPath == "" {
		vPath = "/"
	}
	showHidden := r.URL.Query().Get("showHidden") == "1"

	m, ps, code, err := s.resolveMountAndPerm(r, mountID, vPath)
	if err != nil {
		writeError(w, code, err.Error())
		return
	}
	u := currentUser(r)
	if !ps.Read {
		if auth.NormalizeSubpath(vPath) == "/" && u.Role != "admin" {
			subs, _ := s.auth.ListReadableSubpaths(r.Context(), u, m.ID)
			nodes := make([]filgerfs.TreeNode, 0, len(subs))
			for _, sub := range subs {
				nodes = append(nodes, filgerfs.TreeNode{
					Name:        strings.TrimPrefix(sub, "/"),
					Path:        sub,
					HasChildren: true,
				})
			}
			writeJSON(w, http.StatusOK, map[string]any{"nodes": nodes})
			return
		}
		writeError(w, http.StatusForbidden, "read permission denied")
		return
	}

	nodes, err := filgerfs.ListTree(m.RootPath, vPath, m.FollowSymlinks, showHidden)
	if err != nil {
		writeError(w, mapFSError(err), err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"nodes": nodes})
}

func (s *Server) handleFSStat(w http.ResponseWriter, r *http.Request) {
	mountID := r.URL.Query().Get("mount")
	vPath := r.URL.Query().Get("path")
	m, ps, code, err := s.resolveMountAndPerm(r, mountID, vPath)
	if err != nil {
		writeError(w, code, err.Error())
		return
	}
	if !ps.Read {
		writeError(w, http.StatusForbidden, "read permission denied")
		return
	}
	entry, err := filgerfs.StatEntry(m.RootPath, vPath, m.FollowSymlinks)
	if err != nil {
		writeError(w, mapFSError(err), err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"entry":       entry,
		"permissions": ps,
	})
}

func (s *Server) handleFSSearch(w http.ResponseWriter, r *http.Request) {
	u := currentUser(r)
	query := strings.TrimSpace(r.URL.Query().Get("q"))
	mountID := strings.TrimSpace(r.URL.Query().Get("mount"))
	category := strings.TrimSpace(r.URL.Query().Get("category"))
	showHidden := r.URL.Query().Get("showHidden") == "1"

	var targetMounts []auth.Mount
	if mountID != "" {
		m, err := s.auth.GetMount(r.Context(), mountID)
		if err != nil {
			writeError(w, http.StatusNotFound, "mount not found")
			return
		}
		targetMounts = []auth.Mount{*m}
	} else {
		var err error
		targetMounts, err = s.auth.ListAccessibleMounts(r.Context(), u)
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
	}

	sctx, cancel := context.WithTimeout(r.Context(), 8*time.Second)
	defer cancel()

	allResults := make([]filgerfs.SearchResult, 0, 32)
	for _, m := range targetMounts {
		mountCopy := m
		canRead := func(vp string) bool {
			if u.Role == "admin" {
				return true
			}
			ps, err := s.auth.ResolvePermissions(sctx, u, &mountCopy, vp)
			return err == nil && ps.Read
		}

		res, err := filgerfs.Search(sctx, m.ID, m.Name, m.RootPath, "/", m.FollowSymlinks, canRead, filgerfs.SearchOptions{
			Query:      query,
			Category:   category,
			MaxResults: 120 - len(allResults),
			ShowHidden: showHidden,
		})
		if err == nil {
			allResults = append(allResults, res...)
		}
		if len(allResults) >= 120 {
			break
		}
	}

	writeJSON(w, http.StatusOK, map[string]any{"results": allResults})
}

func (s *Server) handleFSRaw(w http.ResponseWriter, r *http.Request) {
	mountID := r.URL.Query().Get("mount")
	vPath := r.URL.Query().Get("path")
	forceDownload := r.URL.Query().Get("download") == "1" || r.URL.Query().Get("download") == "true"

	m, ps, code, err := s.resolveMountAndPerm(r, mountID, vPath)
	if err != nil {
		writeError(w, code, err.Error())
		return
	}
	if !ps.Read {
		writeError(w, http.StatusForbidden, "read permission denied")
		return
	}

	absPath, _, err := filgerfs.ResolveSafePath(m.RootPath, vPath, m.FollowSymlinks)
	if err != nil {
		writeError(w, mapFSError(err), err.Error())
		return
	}
	serveRawFileSafely(w, r, absPath, forceDownload)
}

func serveRawFileSafely(w http.ResponseWriter, r *http.Request, absPath string, forceDownload bool) {
	f, err := os.Open(absPath)
	if err != nil {
		writeError(w, mapFSError(err), err.Error())
		return
	}
	defer f.Close()

	info, err := f.Stat()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if info.IsDir() {
		writeError(w, http.StatusBadRequest, "cannot stream a directory directly; use download-zip")
		return
	}

	name := info.Name()
	ext := strings.ToLower(filepath.Ext(name))
	mt := filgerfs.DetectMime(name, false)

	// Defense-in-depth: isolate untrusted raw files from executing scripts on Filger's origin.
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Security-Policy", "sandbox")
	w.Header().Set("Content-Type", mt)

	if forceDownload || filgerfs.IsDangerousInlineExt(ext) {
		disp := mime.FormatMediaType("attachment", map[string]string{"filename": name})
		if disp == "" {
			disp = fmt.Sprintf(`attachment; filename="%s"`, url.PathEscape(name))
		}
		w.Header().Set("Content-Disposition", disp)
	} else {
		disp := mime.FormatMediaType("inline", map[string]string{"filename": name})
		if disp != "" {
			w.Header().Set("Content-Disposition", disp)
		}
		w.Header().Set("Accept-Ranges", "bytes")
		w.Header().Set("Cache-Control", "private, max-age=3600")
	}

	http.ServeContent(w, r, name, info.ModTime(), f)
}

func (s *Server) handleFSThumb(w http.ResponseWriter, r *http.Request) {
	mountID := r.URL.Query().Get("mount")
	vPath := r.URL.Query().Get("path")
	m, ps, code, err := s.resolveMountAndPerm(r, mountID, vPath)
	if err != nil {
		writeError(w, code, err.Error())
		return
	}
	if !ps.Read {
		writeError(w, http.StatusForbidden, "read permission denied")
		return
	}

	absPath, _, err := filgerfs.ResolveSafePath(m.RootPath, vPath, m.FollowSymlinks)
	if err != nil {
		writeError(w, mapFSError(err), err.Error())
		return
	}
	ext := strings.ToLower(filepath.Ext(absPath))
	cat := filgerfs.DetectCategory(false, ext, filgerfs.DetectMime(filepath.Base(absPath), false))

	thumbPath, err := s.thumbs.GetOrCreate(r.Context(), absPath, cat)
	if err != nil {
		writeError(w, http.StatusNotFound, "thumbnail unavailable")
		return
	}
	w.Header().Set("Content-Type", "image/jpeg")
	w.Header().Set("Cache-Control", "private, max-age=86400")
	http.ServeFile(w, r, thumbPath)
}

func (s *Server) handleFSReadText(w http.ResponseWriter, r *http.Request) {
	mountID := r.URL.Query().Get("mount")
	vPath := r.URL.Query().Get("path")
	m, ps, code, err := s.resolveMountAndPerm(r, mountID, vPath)
	if err != nil {
		writeError(w, code, err.Error())
		return
	}
	if !ps.Read {
		writeError(w, http.StatusForbidden, "read permission denied")
		return
	}

	maxBytes := s.cfg.Storage.MaxEditableTextMB * 1024 * 1024
	content, err := filgerfs.ReadTextFile(m.RootPath, vPath, m.FollowSymlinks, maxBytes)
	if err != nil {
		writeError(w, mapFSError(err), err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"file":        content,
		"permissions": ps,
	})
}

func (s *Server) handleFSWriteText(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Mount   string `json:"mount"`
		Path    string `json:"path"`
		Content string `json:"content"`
		ETag    string `json:"etag"`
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
	if !ps.Write {
		writeError(w, http.StatusForbidden, "write permission denied")
		return
	}

	maxBytes := s.cfg.Storage.MaxEditableTextMB * 1024 * 1024
	updated, err := filgerfs.WriteTextFile(m.RootPath, body.Path, body.Content, body.ETag, m.FollowSymlinks, maxBytes)
	if err != nil {
		writeError(w, mapFSError(err), err.Error())
		return
	}
	u := currentUser(r)
	s.audit.Log(r.Context(), audit.Entry{
		UserID:     u.ID,
		Username:   u.Username,
		IPAddress:  s.clientIP(r),
		Action:     "edit_file",
		MountID:    m.ID,
		TargetPath: updated.Path,
	})
	writeJSON(w, http.StatusOK, map[string]any{"file": updated})
}

func (s *Server) handleFSMkdir(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Mount string `json:"mount"`
		Path  string `json:"path"`
		Name  string `json:"name"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if body.Path == "" {
		body.Path = "/"
	}
	m, ps, code, err := s.resolveMountAndPerm(r, body.Mount, body.Path)
	if err != nil {
		writeError(w, code, err.Error())
		return
	}
	if !ps.Write {
		writeError(w, http.StatusForbidden, "write permission denied")
		return
	}
	entry, err := filgerfs.Mkdir(m.RootPath, body.Path, body.Name, m.FollowSymlinks)
	if err != nil {
		writeError(w, mapFSError(err), err.Error())
		return
	}
	u := currentUser(r)
	s.audit.Log(r.Context(), audit.Entry{
		UserID: u.ID, Username: u.Username, IPAddress: s.clientIP(r),
		Action: "mkdir", MountID: m.ID, TargetPath: entry.Path,
	})
	writeJSON(w, http.StatusCreated, map[string]any{"entry": entry})
}

func (s *Server) handleFSTouch(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Mount string `json:"mount"`
		Path  string `json:"path"`
		Name  string `json:"name"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if body.Path == "" {
		body.Path = "/"
	}
	m, ps, code, err := s.resolveMountAndPerm(r, body.Mount, body.Path)
	if err != nil {
		writeError(w, code, err.Error())
		return
	}
	if !ps.Write {
		writeError(w, http.StatusForbidden, "write permission denied")
		return
	}
	entry, err := filgerfs.Touch(m.RootPath, body.Path, body.Name, m.FollowSymlinks)
	if err != nil {
		writeError(w, mapFSError(err), err.Error())
		return
	}
	u := currentUser(r)
	s.audit.Log(r.Context(), audit.Entry{
		UserID: u.ID, Username: u.Username, IPAddress: s.clientIP(r),
		Action: "touch", MountID: m.ID, TargetPath: entry.Path,
	})
	writeJSON(w, http.StatusCreated, map[string]any{"entry": entry})
}

func (s *Server) handleFSRename(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Mount   string `json:"mount"`
		Path    string `json:"path"`
		NewName string `json:"newName"`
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
	if !ps.Write {
		writeError(w, http.StatusForbidden, "write permission denied")
		return
	}
	entry, err := filgerfs.Rename(m.RootPath, body.Path, body.NewName, m.FollowSymlinks)
	if err != nil {
		writeError(w, mapFSError(err), err.Error())
		return
	}
	u := currentUser(r)
	s.audit.Log(r.Context(), audit.Entry{
		UserID: u.ID, Username: u.Username, IPAddress: s.clientIP(r),
		Action: "rename", MountID: m.ID, TargetPath: entry.Path, Details: "from " + body.Path,
	})
	writeJSON(w, http.StatusOK, map[string]any{"entry": entry})
}

func (s *Server) handleFSCopy(w http.ResponseWriter, r *http.Request) {
	s.handleCopyOrMove(w, r, false)
}

func (s *Server) handleFSMove(w http.ResponseWriter, r *http.Request) {
	s.handleCopyOrMove(w, r, true)
}

func (s *Server) handleCopyOrMove(w http.ResponseWriter, r *http.Request, isMove bool) {
	var body struct {
		SrcMount string   `json:"srcMount"`
		Paths    []string `json:"paths"`
		DstMount string   `json:"dstMount"`
		DstDir   string   `json:"dstDir"`
		Conflict string   `json:"conflict"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if len(body.Paths) == 0 {
		writeError(w, http.StatusBadRequest, "no source paths provided")
		return
	}
	if body.DstMount == "" {
		body.DstMount = body.SrcMount
	}
	if body.DstDir == "" {
		body.DstDir = "/"
	}

	dstM, dstPerm, code, err := s.resolveMountAndPerm(r, body.DstMount, body.DstDir)
	if err != nil {
		writeError(w, code, err.Error())
		return
	}
	if !dstPerm.Write {
		writeError(w, http.StatusForbidden, "write permission denied on destination")
		return
	}

	results := make([]string, 0, len(body.Paths))
	for _, sp := range body.Paths {
		srcM, srcPerm, scode, serr := s.resolveMountAndPerm(r, body.SrcMount, sp)
		if serr != nil {
			writeError(w, scode, serr.Error())
			return
		}
		if !srcPerm.Read || (isMove && !srcPerm.Write) {
			writeError(w, http.StatusForbidden, "insufficient permissions on source: "+sp)
			return
		}
		var outPath string
		if isMove {
			outPath, err = filgerfs.MovePath(srcM.RootPath, sp, dstM.RootPath, body.DstDir, srcM.FollowSymlinks && dstM.FollowSymlinks, body.Conflict)
		} else {
			outPath, err = filgerfs.CopyPath(srcM.RootPath, sp, dstM.RootPath, body.DstDir, srcM.FollowSymlinks && dstM.FollowSymlinks, body.Conflict)
		}
		if err != nil {
			writeError(w, mapFSError(err), err.Error())
			return
		}
		if outPath != "" {
			results = append(results, outPath)
		}
	}

	action := "copy"
	if isMove {
		action = "move"
	}
	u := currentUser(r)
	s.audit.Log(r.Context(), audit.Entry{
		UserID: u.ID, Username: u.Username, IPAddress: s.clientIP(r),
		Action: action, MountID: dstM.ID, TargetPath: body.DstDir,
		Details: fmt.Sprintf("%d item(s)", len(results)),
	})
	writeJSON(w, http.StatusOK, map[string]any{"paths": results})
}

func (s *Server) handleFSDownloadZip(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Mount string   `json:"mount"`
		Paths []string `json:"paths"`
		Name  string   `json:"name"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if len(body.Paths) == 0 {
		writeError(w, http.StatusBadRequest, "no paths selected")
		return
	}
	var mount *auth.Mount
	for _, p := range body.Paths {
		m, ps, code, err := s.resolveMountAndPerm(r, body.Mount, p)
		if err != nil {
			writeError(w, code, err.Error())
			return
		}
		if !ps.Read {
			writeError(w, http.StatusForbidden, "read permission denied for "+p)
			return
		}
		mount = m
	}

	zipName := strings.TrimSpace(body.Name)
	if zipName == "" {
		if len(body.Paths) == 1 {
			zipName = path.Base(body.Paths[0]) + ".zip"
		} else {
			zipName = "filger-download.zip"
		}
	}
	if !strings.HasSuffix(strings.ToLower(zipName), ".zip") {
		zipName += ".zip"
	}

	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": zipName}))
	w.Header().Set("X-Accel-Buffering", "no")

	_ = archive.StreamZip(r.Context(), mount.RootPath, body.Paths, mount.FollowSymlinks, w)
}

func (s *Server) handleFSUploadDirect(w http.ResponseWriter, r *http.Request) {
	maxMem := int64(32 << 20)
	if err := r.ParseMultipartForm(maxMem); err != nil {
		writeError(w, http.StatusBadRequest, "invalid multipart upload: "+err.Error())
		return
	}
	mountID := r.FormValue("mount")
	targetDir := r.FormValue("path")
	if targetDir == "" {
		targetDir = "/"
	}
	conflict := r.FormValue("conflict")

	m, ps, code, err := s.resolveMountAndPerm(r, mountID, targetDir)
	if err != nil {
		writeError(w, code, err.Error())
		return
	}
	if !ps.Write {
		writeError(w, http.StatusForbidden, "write permission denied")
		return
	}

	files := r.MultipartForm.File["files"]
	if len(files) == 0 {
		files = r.MultipartForm.File["file"]
	}
	if len(files) == 0 {
		writeError(w, http.StatusBadRequest, "no files provided")
		return
	}

	relPaths := r.MultipartForm.Value["relativePaths"]
	uploaded := make([]*filgerfs.FileEntry, 0, len(files))

	for i, fh := range files {
		rel := fh.Filename
		if i < len(relPaths) && strings.TrimSpace(relPaths[i]) != "" {
			rel = relPaths[i]
		}
		f, err := fh.Open()
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		entry, saveErr := filgerfs.SaveDirectUpload(m.RootPath, m.FollowSymlinks, targetDir, rel, fh.Filename, conflict, f)
		_ = f.Close()
		if saveErr != nil {
			writeError(w, mapFSError(saveErr), saveErr.Error())
			return
		}
		uploaded = append(uploaded, entry)
	}

	u := currentUser(r)
	s.audit.Log(r.Context(), audit.Entry{
		UserID: u.ID, Username: u.Username, IPAddress: s.clientIP(r),
		Action: "upload", MountID: m.ID, TargetPath: targetDir,
		Details: fmt.Sprintf("%d file(s)", len(uploaded)),
	})
	writeJSON(w, http.StatusCreated, map[string]any{"entries": uploaded})
}

func (s *Server) handleFSUploadInit(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Mount        string `json:"mount"`
		Path         string `json:"path"`
		RelativePath string `json:"relativePath"`
		FileName     string `json:"fileName"`
		TotalSize    int64  `json:"totalSize"`
		Conflict     string `json:"conflict"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if body.Path == "" {
		body.Path = "/"
	}
	m, ps, code, err := s.resolveMountAndPerm(r, body.Mount, body.Path)
	if err != nil {
		writeError(w, code, err.Error())
		return
	}
	if !ps.Write {
		writeError(w, http.StatusForbidden, "write permission denied")
		return
	}
	u := currentUser(r)
	sess, err := s.uploads.Init(u.ID, m.ID, m.RootPath, m.FollowSymlinks, body.Path, body.RelativePath, body.FileName, body.TotalSize, body.Conflict)
	if err != nil {
		writeError(w, mapFSError(err), err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{
		"upload":        sess,
		"maxChunkBytes": s.uploads.MaxChunkBytes(),
	})
}

func (s *Server) handleFSUploadChunk(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	u := currentUser(r)
	offsetStr := r.Header.Get("X-Upload-Offset")
	if offsetStr == "" {
		offsetStr = r.URL.Query().Get("offset")
	}
	offset, err := strconv.ParseInt(offsetStr, 10, 64)
	if err != nil || offset < 0 {
		writeError(w, http.StatusBadRequest, "invalid upload offset")
		return
	}

	sess, err := s.uploads.WriteChunk(id, u.ID, offset, r.Body)
	if err != nil {
		if errors.Is(err, filgerfs.ErrUploadNotFound) {
			writeError(w, http.StatusNotFound, err.Error())
			return
		}
		if errors.Is(err, filgerfs.ErrChunkOffset) {
			writeError(w, http.StatusConflict, err.Error())
			return
		}
		writeError(w, mapFSError(err), err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"upload": sess})
}

func (s *Server) handleFSUploadComplete(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	u := currentUser(r)

	meta, err := s.uploads.Get(id, u.ID)
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}

	entry, err := s.uploads.Complete(id, u.ID)
	if err != nil {
		writeError(w, mapFSError(err), err.Error())
		return
	}

	s.audit.Log(r.Context(), audit.Entry{
		UserID: u.ID, Username: u.Username, IPAddress: s.clientIP(r),
		Action: "upload", MountID: meta.MountID, TargetPath: entry.Path,
		Details: fmt.Sprintf("chunked %d bytes", entry.Size),
	})
	writeJSON(w, http.StatusCreated, map[string]any{"entry": entry})
}

func (s *Server) handleFSUploadCancel(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	u := currentUser(r)
	if err := s.uploads.Cancel(id, u.ID); err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}
