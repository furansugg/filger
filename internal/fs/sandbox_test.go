package fs

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestResolveSafePathSecurity(t *testing.T) {
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "docs"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "docs", "hello.txt"), []byte("hi"), 0o644); err != nil {
		t.Fatal(err)
	}

	// Valid paths
	abs, clean, err := ResolveSafePath(root, "/docs/hello.txt", false)
	if err != nil {
		t.Fatalf("expected valid path, got err: %v", err)
	}
	if clean != "/docs/hello.txt" {
		t.Fatalf("unexpected clean path: %s", clean)
	}
	if filepath.Base(abs) != "hello.txt" {
		t.Fatalf("unexpected abs path: %s", abs)
	}

	// Traversal & hostile inputs must fail
	badPaths := []string{
		"/../secret.txt",
		"/docs/../../Windows/System32",
		`..\..\secret`,
		"C:/Windows/win.ini",
		"/docs/file.txt:hiddenstream",
		"/docs/CON",
		"/docs/NUL.txt",
		"/docs/COM1",
		"/docs/bad\x00name.txt",
		"/.filger_trash",
		"/docs/.filger_trash/abc",
		"/docs/trailing.",
		"/docs/trailing ",
	}
	for _, bp := range badPaths {
		if _, _, err := ResolveSafePath(root, bp, false); err == nil {
			t.Errorf("expected error for hostile path %q, but succeeded", bp)
		}
	}
}

func TestTextEditAndUploadChunked(t *testing.T) {
	root := t.TempDir()
	if _, err := Mkdir(root, "/", "notes", false); err != nil {
		t.Fatalf("mkdir failed: %v", err)
	}
	if _, err := Touch(root, "/notes", "readme.md", false); err != nil {
		t.Fatalf("touch failed: %v", err)
	}

	// Write text & test ETag conflict
	written, err := WriteTextFile(root, "/notes/readme.md", "# Hello Filger", "", false, 1024*1024)
	if err != nil {
		t.Fatalf("write text failed: %v", err)
	}
	if _, err := WriteTextFile(root, "/notes/readme.md", "# Stale", `"wrong-etag"`, false, 1024*1024); !errors.Is(err, ErrETagMismatch) {
		t.Fatalf("expected ErrETagMismatch, got %v", err)
	}
	readBack, err := ReadTextFile(root, "/notes/readme.md", false, 1024*1024)
	if err != nil || readBack.Content != "# Hello Filger" {
		t.Fatalf("read back failed: err=%v content=%q", err, readBack.Content)
	}
	if written.ETag != readBack.ETag {
		t.Fatalf("etag mismatch: %s vs %s", written.ETag, readBack.ETag)
	}

	// Binary detection
	if err := os.WriteFile(filepath.Join(root, "bin.dat"), []byte{0x00, 0x01, 0x02, 0xFF}, 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := ReadTextFile(root, "/bin.dat", false, 1024*1024); !errors.Is(err, ErrBinaryFile) {
		t.Fatalf("expected ErrBinaryFile, got %v", err)
	}

	// Self-recursion prevention
	if _, err := CopyPath(root, "/notes", root, "/notes", false, "rename"); !errors.Is(err, ErrSelfRecursion) {
		t.Fatalf("expected ErrSelfRecursion, got %v", err)
	}

	// Resumable chunked upload
	um := NewUploadManager(t.TempDir(), 16)
	payload := []byte("chunk-one-data|chunk-two-data")
	sess, err := um.Init("u1", "m1", root, false, "/notes", "sub/uploaded.txt", "uploaded.txt", int64(len(payload)), "rename")
	if err != nil {
		t.Fatalf("upload init failed: %v", err)
	}
	if _, err := um.WriteChunk(sess.ID, "u1", 0, bytes.NewReader(payload[:14])); err != nil {
		t.Fatalf("chunk 1 failed: %v", err)
	}
	if _, err := um.WriteChunk(sess.ID, "u1", 14, bytes.NewReader(payload[14:])); err != nil {
		t.Fatalf("chunk 2 failed: %v", err)
	}
	entry, err := um.Complete(sess.ID, "u1")
	if err != nil {
		t.Fatalf("upload complete failed: %v", err)
	}
	if entry.Path != "/notes/sub/uploaded.txt" || entry.Size != int64(len(payload)) {
		t.Fatalf("unexpected uploaded entry: %+v", entry)
	}
}
