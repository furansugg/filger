package archive

import (
	"archive/tar"
	"archive/zip"
	"compress/gzip"
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestZipSlipAndZipBombBlocked(t *testing.T) {
	root := t.TempDir()
	ctx := context.Background()

	// Create malicious Zip Slip archive
	evilZip := filepath.Join(root, "evil.zip")
	f, err := os.Create(evilZip)
	if err != nil {
		t.Fatal(err)
	}
	zw := zip.NewWriter(f)
	w, _ := zw.Create("../escaped.txt")
	_, _ = w.Write([]byte("pwned"))
	_ = zw.Close()
	_ = f.Close()

	if _, err := ExtractZip(ctx, root, "/evil.zip", "/out", false, ExtractLimits{}, nil); !errors.Is(err, ErrZipSlip) {
		t.Fatalf("expected ErrZipSlip, got %v", err)
	}
	if _, err := os.Stat(filepath.Join(filepath.Dir(root), "escaped.txt")); err == nil {
		t.Fatalf("Zip Slip wrote file outside sandbox!")
	}

	// Create Zip Bomb exceeding MaxTotalBytes
	bombZip := filepath.Join(root, "bomb.zip")
	bf, _ := os.Create(bombZip)
	bzw := zip.NewWriter(bf)
	bw, _ := bzw.Create("huge.txt")
	_, _ = bw.Write([]byte(strings.Repeat("A", 4096)))
	_ = bzw.Close()
	_ = bf.Close()

	if _, err := ExtractZip(ctx, root, "/bomb.zip", "/out2", false, ExtractLimits{MaxTotalBytes: 512, MaxFiles: 10}, nil); !errors.Is(err, ErrZipBombSize) {
		t.Fatalf("expected ErrZipBombSize, got %v", err)
	}

	// Unlimited mode (-1) allows extracting without size or file-count cap.
	cnt, err := ExtractZip(ctx, root, "/bomb.zip", "/out-unlimited", false, ExtractLimits{MaxTotalBytes: -1, MaxFiles: -1}, nil)
	if err != nil || cnt != 1 {
		t.Fatalf("expected unlimited extract to succeed, got cnt=%d err=%v", cnt, err)
	}

	// AllowArchiveSizeFloor scales cap up to at least 2x archive on-disk size (for legitimate huge archives).
	maxB, _ := resolveExtractLimits(ExtractLimits{MaxTotalBytes: 1024, AllowArchiveSizeFloor: true}, 4096)
	if maxB != 8192 {
		t.Fatalf("expected floor 8192, got %d", maxB)
	}
}

func TestCompressAndExtractRoundTrip(t *testing.T) {
	root := t.TempDir()
	ctx := context.Background()

	_ = os.MkdirAll(filepath.Join(root, "src", "sub"), 0o755)
	_ = os.WriteFile(filepath.Join(root, "src", "a.txt"), []byte("alpha"), 0o644)
	_ = os.WriteFile(filepath.Join(root, "src", "sub", "b.txt"), []byte("beta"), 0o644)

	outZip, err := CompressToZip(ctx, root, []string{"/src"}, "/", "bundle.zip", false, nil)
	if err != nil {
		t.Fatalf("compress failed: %v", err)
	}
	if outZip != "/bundle.zip" {
		t.Fatalf("unexpected outZip: %s", outZip)
	}

	cnt, err := ExtractZip(ctx, root, "/bundle.zip", "/extracted", false, ExtractLimits{MaxTotalBytes: 10 * 1024 * 1024, MaxFiles: 100}, nil)
	if err != nil {
		t.Fatalf("extract failed: %v", err)
	}
	if cnt != 2 {
		t.Fatalf("expected 2 extracted files, got %d", cnt)
	}
	raw, err := os.ReadFile(filepath.Join(root, "extracted", "src", "sub", "b.txt"))
	if err != nil || string(raw) != "beta" {
		t.Fatalf("round-trip content mismatch: err=%v raw=%q", err, string(raw))
	}
}

func TestInspectOpenAndExtractFormats(t *testing.T) {
	root := t.TempDir()
	ctx := context.Background()

	// 1. Format detection & stem trimming
	if DetectFormat("backup.tar.gz") != "tar.gz" || TrimArchiveStem("backup.tar.gz") != "backup" {
		t.Fatalf("tar.gz detection/stem mismatch")
	}
	if DetectFormat("game.RAR") != "rar" || DetectFormat("docs.7z") != "7z" {
		t.Fatalf("rar/7z detection mismatch")
	}

	// 2. ZIP inspection (with missing explicit parent dir headers) + single-entry read
	zipPath := filepath.Join(root, "nested.zip")
	zf, err := os.Create(zipPath)
	if err != nil {
		t.Fatal(err)
	}
	zw := zip.NewWriter(zf)
	w1, _ := zw.Create("docs/guide/readme.md")
	_, _ = w1.Write([]byte("# Hello Filger Archive"))
	w2, _ := zw.Create("../evil.txt")
	_, _ = w2.Write([]byte("ignored"))
	_ = zw.Close()
	_ = zf.Close()

	zInfo, err := InspectArchive(ctx, zipPath, "")
	if err != nil {
		t.Fatalf("InspectArchive zip failed: %v", err)
	}
	if zInfo.Format != "zip" || zInfo.FileCount != 1 || zInfo.DirCount != 2 {
		t.Fatalf("unexpected zip info (expected 1 safe file + 2 synthesized dirs): %+v", zInfo)
	}

	rc, entry, err := OpenEntry(ctx, zipPath, "docs/guide/readme.md", "")
	if err != nil {
		t.Fatalf("OpenEntry zip failed: %v", err)
	}
	data, _ := io.ReadAll(rc)
	_ = rc.Close()
	if entry.Name != "readme.md" || string(data) != "# Hello Filger Archive" {
		t.Fatalf("unexpected zip entry content: %+v %q", entry, string(data))
	}
	if _, _, err := OpenEntry(ctx, zipPath, "../evil.txt", ""); !errors.Is(err, ErrEntryNotFound) {
		t.Fatalf("expected traversal entry blocked, got %v", err)
	}

	// 3. tar.gz inspection, single-entry read, and safe extraction
	tgzPath := filepath.Join(root, "release.tar.gz")
	tf, err := os.Create(tgzPath)
	if err != nil {
		t.Fatal(err)
	}
	gzw := gzip.NewWriter(tf)
	tw := tar.NewWriter(gzw)
	payload := []byte("tarball-ok")
	_ = tw.WriteHeader(&tar.Header{Name: "app/config.yaml", Mode: 0o644, Size: int64(len(payload))})
	_, _ = tw.Write(payload)
	_ = tw.Close()
	_ = gzw.Close()
	_ = tf.Close()

	tInfo, err := InspectArchive(ctx, tgzPath, "")
	if err != nil {
		t.Fatalf("InspectArchive tar.gz failed: %v", err)
	}
	if tInfo.Format != "tar.gz" || tInfo.FileCount != 1 || tInfo.DirCount != 1 {
		t.Fatalf("unexpected tar.gz info: %+v", tInfo)
	}

	trc, _, err := OpenEntry(ctx, tgzPath, "app/config.yaml", "")
	if err != nil {
		t.Fatalf("OpenEntry tar.gz failed: %v", err)
	}
	tdata, _ := io.ReadAll(trc)
	_ = trc.Close()
	if string(tdata) != "tarball-ok" {
		t.Fatalf("unexpected tar.gz entry payload: %q", string(tdata))
	}

	n, err := ExtractArchive(ctx, root, "/release.tar.gz", "/out-tgz", "", false, ExtractLimits{MaxTotalBytes: 1024 * 1024, MaxFiles: 10}, nil)
	if err != nil || n != 1 {
		t.Fatalf("ExtractArchive tar.gz failed: n=%d err=%v", n, err)
	}
	extRaw, err := os.ReadFile(filepath.Join(root, "out-tgz", "app", "config.yaml"))
	if err != nil || string(extRaw) != "tarball-ok" {
		t.Fatalf("extracted tar.gz content mismatch: err=%v raw=%q", err, string(extRaw))
	}
}
