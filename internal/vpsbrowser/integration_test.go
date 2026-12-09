package vpsbrowser

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestInteractiveClickToPlayAndSniffE2E(t *testing.T) {
	binPath, name := DetectBrowser("")
	if binPath == "" {
		t.Skip("no local Chromium/Chrome/Edge/Brave binary detected; skipping live CDP E2E test")
	}
	t.Logf("using local browser: %s (%s)", name, binPath)

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/watch":
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			_, _ = w.Write([]byte(`<!doctype html>
<html>
<head><title>Frieren Episode 01</title></head>
<body style="margin:0;background:#111;color:#fff;font-family:sans-serif">
  <button id="play" style="position:fixed;left:20px;top:20px;width:240px;height:120px;font-size:24px;background:#2563eb;color:#fff;border:none;border-radius:12px">
    PLAY VIDEO
  </button>
  <div id="status" style="position:fixed;left:20px;top:170px">idle</div>
  <script>
    document.getElementById('play').addEventListener('click', async () => {
      document.getElementById('status').textContent = 'playing';
      await fetch('/stream/token123/master.m3u8');
      await fetch('/subs/ep01.id.ass');
    });
  </script>
</body>
</html>`))
		case "/stream/token123/master.m3u8":
			w.Header().Set("Content-Type", "application/vnd.apple.mpegurl")
			_, _ = w.Write([]byte("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1200000\n720p.m3u8\n"))
		case "/subs/ep01.id.ass":
			w.Header().Set("Content-Type", "text/plain; charset=utf-8")
			_, _ = w.Write([]byte("[Script Info]\nTitle: Test\n"))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	mgr := NewManager(ManagerConfig{
		BrowserPath:     binPath,
		ProfileBaseDir:  t.TempDir(),
		AllowPrivateIPs: true, // allow httptest loopback in test
		IdleTimeout:     2 * time.Minute,
	})
	defer mgr.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	// 1. Launch VPS Browser pointing to our test watch page
	info, err := mgr.Start(ctx, "user-1", true, srv.URL+"/watch", true)
	if err != nil {
		t.Fatalf("Start failed: %v", err)
	}
	if info.Width != ViewportWidth || info.Height != ViewportHeight {
		t.Fatalf("unexpected viewport dimensions: %dx%d", info.Width, info.Height)
	}

	// 2. Wait for page /watch to finish loading (title populated) and verify live JPEG frame arrives
	loadDeadline := time.Now().Add(12 * time.Second)
	titleReady := false
	for time.Now().Before(loadDeadline) {
		si, _, _ := mgr.SnapshotMedia("user-1", true)
		if si.Title == "Frieren Episode 01" {
			titleReady = true
			break
		}
		time.Sleep(120 * time.Millisecond)
	}
	if !titleReady {
		diag := ""
		if sess, serr := mgr.activeSession("user-1", true); serr == nil {
			diag = sess.debugDiagnostics()
		}
		t.Fatalf("page /watch did not finish loading within 12s: %s", diag)
	}
	frame, seq, si, err := mgr.WaitFrame(ctx, "user-1", true, 0, 8*time.Second)
	if err != nil {
		t.Fatalf("WaitFrame failed: %v", err)
	}
	t.Logf("loaded page url=%q title=%q frameBytes=%d seq=%d", si.URL, si.Title, len(frame), seq)
	if seq == 0 || len(frame) < 500 || frame[0] != 0xFF || frame[1] != 0xD8 {
		t.Fatalf("expected valid JPEG screencast frame, got seq=%d len=%d", seq, len(frame))
	}

	// 3. Before clicking Play, zero streams should be captured
	_, beforeItems, err := mgr.SnapshotMedia("user-1", true)
	if err != nil {
		t.Fatalf("SnapshotMedia before click: %v", err)
	}
	if len(beforeItems) != 0 {
		t.Fatalf("expected 0 captured items before clicking Play, got %d", len(beforeItems))
	}

	// 4. Dispatch a real interactive click on the PLAY VIDEO button (center ~ 140, 80)
	if err := mgr.DispatchInput(ctx, "user-1", true, InputEvent{Type: "click", X: 140, Y: 80}); err != nil {
		t.Fatalf("DispatchInput click failed: %v", err)
	}

	// 5. Wait up to 6s for both master.m3u8 and ep01.id.ass to appear in SnapshotMedia
	var hlsItem, subItem *CapturedMedia
	retriedClick := false
	startWait := time.Now()
	deadline := startWait.Add(6 * time.Second)
	for time.Now().Before(deadline) {
		_, list, _ := mgr.SnapshotMedia("user-1", true)
		hlsItem, subItem = nil, nil
		for i := range list {
			if list[i].Category == "stream" && list[i].Format == "HLS" {
				c := list[i]
				hlsItem = &c
			}
			if list[i].Category == "subtitle" && list[i].Format == "ASS" {
				c := list[i]
				subItem = &c
			}
		}
		if hlsItem != nil && subItem != nil {
			break
		}
		if !retriedClick && time.Since(startWait) > 2*time.Second {
			retriedClick = true
			_ = mgr.DispatchInput(ctx, "user-1", true, InputEvent{Type: "click", X: 140, Y: 80})
		}
		time.Sleep(150 * time.Millisecond)
	}
	if hlsItem == nil || subItem == nil {
		_, list, _ := mgr.SnapshotMedia("user-1", true)
		diag := ""
		if sess, serr := mgr.activeSession("user-1", true); serr == nil {
			diag = sess.debugDiagnostics()
		}
		t.Fatalf("expected both HLS stream & ASS subtitle after click, got: %+v (%s)", list, diag)
	}
	if !hlsItem.HasReferer {
		t.Fatalf("expected Referer captured on HLS item: %+v", hlsItem)
	}
	if subItem.Lang != "id" {
		t.Fatalf("expected ASS subtitle lang 'id', got %q", subItem.Lang)
	}

	// 6. PrepareDownload pairs HLS + ASS and preserves Referer
	item, hdrs, subs, err := mgr.PrepareDownload(ctx, "user-1", true, hlsItem.ID, []string{subItem.ID}, true)
	if err != nil {
		t.Fatalf("PrepareDownload failed: %v", err)
	}
	if item.URL != srv.URL+"/stream/token123/master.m3u8" {
		t.Fatalf("unexpected prepared item URL: %q", item.URL)
	}
	if hdrs["Referer"] == "" {
		t.Fatalf("expected non-empty Referer in prepared download headers")
	}
	if len(subs) != 1 || subs[0].Ext != ".ass" || subs[0].Lang != "id" {
		t.Fatalf("unexpected paired subtitle targets: %+v", subs)
	}

	// 7. Cleanly stop session
	if err := mgr.Stop("user-1", true); err != nil {
		t.Fatalf("Stop failed: %v", err)
	}
	if st := mgr.Status("user-1", true); st.Session != nil {
		t.Fatalf("expected nil session after Stop")
	}
}
