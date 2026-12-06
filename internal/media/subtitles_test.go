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
