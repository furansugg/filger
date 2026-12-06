package vpsbrowser

import (
	"testing"
)

func TestClassifyNetworkResponseAndFilters(t *testing.T) {
	// 1. HLS master.m3u8 gets smart page-title filename & Master badge
	m := classifyNetworkResponse(
		"https://cdn.example.com/stream/Hv3V6-WdCVH9R_3bv3346A/abc/1796601267/76596646/master.m3u8",
		200,
		"application/vnd.apple.mpegurl",
		map[string]string{"content-type": "application/vnd.apple.mpegurl"},
		"Frieren Episode 01 - Watch",
	)
	if m == nil {
		t.Fatal("expected master.m3u8 to be classified")
	}
	if m.Category != "stream" || m.Format != "HLS" || m.Quality != "Master" {
		t.Fatalf("unexpected HLS classification: %+v", m)
	}
	if m.SuggestedName != "Frieren Episode 01 - Watch.mp4" {
		t.Fatalf("unexpected suggestedName: %q", m.SuggestedName)
	}

	// 2. .ass subtitle detected with Indonesian language code
	sub := classifyNetworkResponse(
		"https://subs.example.com/tracks/ep01.indonesian.ass",
		200,
		"text/plain",
		nil,
		"Frieren Episode 01",
	)
	if sub == nil || sub.Category != "subtitle" || sub.Format != "ASS" || sub.Lang != "id" {
		t.Fatalf("unexpected ASS subtitle classification: %+v", sub)
	}

	// 3. Storyboard thumbnails.vtt filtered out
	if sb := classifyNetworkResponse("https://cdn.example.com/preview/thumbnails.vtt", 200, "text/vtt", nil, ""); sb != nil {
		t.Fatalf("expected storyboard VTT to be filtered out, got %+v", sb)
	}

	// 4. Small HLS .ts / DASH .m4s segments filtered out
	if seg := classifyNetworkResponse("https://cdn.example.com/hls/seg_00012.ts", 200, "video/mp2t", map[string]string{"content-length": "524288"}, ""); seg != nil {
		t.Fatalf("expected HLS .ts segment to be filtered out, got %+v", seg)
	}
	if seg := classifyNetworkResponse("https://cdn.example.com/dash/chunk-001.m4s", 200, "video/iso.segment", nil, ""); seg != nil {
		t.Fatalf("expected DASH .m4s segment to be filtered out, got %+v", seg)
	}

	// 5. Redirect 302 skipped
	if redir := classifyNetworkResponse("https://cdn.example.com/master.m3u8", 302, "application/vnd.apple.mpegurl", nil, ""); redir != nil {
		t.Fatalf("expected 302 response to be skipped, got %+v", redir)
	}
}
