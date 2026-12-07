package media

import (
	"encoding/binary"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"unicode/utf16"
)

func TestDiscoverAndConvertASSSubtitles(t *testing.T) {
	dir := t.TempDir()
	videoPath := filepath.Join(dir, "Episode_01.mp4")
	if err := os.WriteFile(videoPath, []byte("mp4"), 0o644); err != nil {
		t.Fatal(err)
	}

	sampleASS := `[Script Info]
Title: Filger ASS Test
ScriptType: v4.00+
PlayResX: 1920
PlayResY: 1080

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,Arial,64,&H00FFFFFF,&H000000FF,&H00000000,&H80000000,0,0,0,0,100,100,0,0,1,3,1,2,20,20,30,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:01.25,0:00:04.50,Default,,0,0,0,,{\i1}Halo, dunia!{\i0}\NBaris kedua, dengan koma.
Dialogue: 0,0:00:05.00,0:00:08.00,Default,,0,0,0,,{\an8\c&H00FFFF&}Tanda Atas Layar
Dialogue: 0,0:00:02.00,0:00:03.00,Default,,0,0,0,,{\p1}m 0 0 l 100 0 100 100 0 100{\p0}
`
	if err := os.WriteFile(filepath.Join(dir, "Episode_01.id.ass"), []byte(sampleASS), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "episode_01.en.ssa"), []byte(sampleASS), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "Other_Show.ass"), []byte(sampleASS), 0o644); err != nil {
		t.Fatal(err)
	}

	tracks := DiscoverSidecarSubtitles(videoPath, "/Anime/Episode_01.mp4")
	if len(tracks) != 2 {
		t.Fatalf("expected 2 matching tracks (.ass & .ssa), got %d: %+v", len(tracks), tracks)
	}

	foundID := false
	foundEN := false
	for _, tr := range tracks {
		if tr.Format == "ass" && tr.Lang == "id" && strings.Contains(tr.Label, "Indonesian") {
			foundID = true
		}
		if tr.Format == "ssa" && tr.Lang == "en" && strings.Contains(tr.Label, "English") {
			foundEN = true
		}
	}
	if !foundID || !foundEN {
		t.Fatalf("unexpected discovered tracks: %+v", tracks)
	}

	vtt := ConvertSubtitleToWebVTT("Episode_01.id.ass", sampleASS)
	if !strings.HasPrefix(vtt, "WEBVTT\n\n") {
		t.Fatalf("expected WEBVTT header, got:\n%s", vtt)
	}
	if !strings.Contains(vtt, "00:00:01.250 --> 00:00:04.500\n<i>Halo, dunia!</i>\nBaris kedua, dengan koma.") {
		t.Errorf("unexpected dialogue conversion in WebVTT:\n%s", vtt)
	}
	if !strings.Contains(vtt, "00:00:05.000 --> 00:00:08.000 line:8%\nTanda Atas Layar") {
		t.Errorf("expected top-aligned sign with line:8%% in WebVTT:\n%s", vtt)
	}
	if strings.Contains(vtt, "m 0 0 l 100") {
		t.Errorf("vector drawing cue should be stripped from WebVTT:\n%s", vtt)
	}

	// Verify UTF-16LE BOM decoding (common in Windows/Aegisub .ass files).
	u16 := utf16.Encode([]rune(sampleASS))
	utf16Bytes := make([]byte, 2+len(u16)*2)
	utf16Bytes[0] = 0xFF
	utf16Bytes[1] = 0xFE
	for i, v := range u16 {
		binary.LittleEndian.PutUint16(utf16Bytes[2+i*2:], v)
	}
	decoded := DecodeSubtitleText(utf16Bytes)
	if !strings.Contains(decoded, "Halo, dunia!") {
		t.Fatalf("UTF-16LE decode failed: %q", decoded)
	}
}

func TestDiscoverSubfolderSubtitles(t *testing.T) {
	// Case 1: Multi-video folder with Subs/, custom subfolder, and per-video Subs/<stem>/ nested folder.
	multiDir := t.TempDir()
	ep1 := filepath.Join(multiDir, "Episode_01.mkv")
	ep2 := filepath.Join(multiDir, "Episode_02.mkv")
	_ = os.WriteFile(ep1, []byte("v1"), 0o644)
	_ = os.WriteFile(ep2, []byte("v2"), 0o644)

	_ = os.MkdirAll(filepath.Join(multiDir, "Subs", "Episode_01"), 0o755)
	_ = os.MkdirAll(filepath.Join(multiDir, "Subs", "Episode_02"), 0o755)
	_ = os.MkdirAll(filepath.Join(multiDir, "Sub Indo"), 0o755)

	_ = os.WriteFile(filepath.Join(multiDir, "Subs", "Episode_01.en.srt"), []byte("1\n00:00:01,000 --> 00:00:02,000\nHi\n"), 0o644)
	_ = os.WriteFile(filepath.Join(multiDir, "Subs", "Episode_02.en.srt"), []byte("1\n00:00:01,000 --> 00:00:02,000\nEp2\n"), 0o644)
	_ = os.WriteFile(filepath.Join(multiDir, "Subs", "Unrelated.srt"), []byte("1\n00:00:01,000 --> 00:00:02,000\nNope\n"), 0o644)
	_ = os.WriteFile(filepath.Join(multiDir, "Subs", "Episode_01", "2_Indonesian.ass"), []byte("[Script Info]\n"), 0o644)
	_ = os.WriteFile(filepath.Join(multiDir, "Subs", "Episode_02", "2_Indonesian.ass"), []byte("[Script Info]\n"), 0o644)
	_ = os.WriteFile(filepath.Join(multiDir, "Sub Indo", "Episode_01.ass"), []byte("[Script Info]\n"), 0o644)

	tracks := DiscoverSidecarSubtitles(ep1, "/Anime/Episode_01.mkv")
	if len(tracks) != 3 {
		t.Fatalf("expected 3 subfolder tracks for Episode_01, got %d: %+v", len(tracks), tracks)
	}
	rels := map[string]SubtitleTrack{}
	for _, tr := range tracks {
		rels[tr.RelPath] = tr
	}
	if _, ok := rels["/Anime/Subs/Episode_01.en.srt"]; !ok {
		t.Errorf("missing Subs/Episode_01.en.srt in %+v", tracks)
	}
	if tr, ok := rels["/Anime/Subs/Episode_01/2_Indonesian.ass"]; !ok || tr.Lang != "id" || !strings.Contains(tr.Label, "Indonesian") {
		t.Errorf("missing or mislabeled per-video nested track: %+v", tr)
	}
	if _, ok := rels["/Anime/Sub Indo/Episode_01.ass"]; !ok {
		t.Errorf("missing Sub Indo/Episode_01.ass in %+v", tracks)
	}

	// Case 2: Single-video folder with Subs/2_English.srt & Subs/3_Indonesian.ass (filenames don't repeat movie title).
	movieDir := t.TempDir()
	moviePath := filepath.Join(movieDir, "Inception.2010.1080p.mp4")
	_ = os.WriteFile(moviePath, []byte("mp4"), 0o644)
	_ = os.MkdirAll(filepath.Join(movieDir, "Subs"), 0o755)
	_ = os.WriteFile(filepath.Join(movieDir, "Subs", "2_English.srt"), []byte("WEBVTT\n"), 0o644)
	_ = os.WriteFile(filepath.Join(movieDir, "Subs", "3_Indonesian.ass"), []byte("[Script Info]\n"), 0o644)

	movieTracks := DiscoverSidecarSubtitles(moviePath, "/Movies/Inception/Inception.2010.1080p.mp4")
	if len(movieTracks) != 2 {
		t.Fatalf("expected 2 tracks in single-video Subs folder, got %d: %+v", len(movieTracks), movieTracks)
	}
}
