package media

import (
	"bytes"
	"compress/zlib"
	"encoding/binary"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"unicode/utf16"
)

type syntheticNameRec struct {
	platformID uint16
	encodingID uint16
	languageID uint16
	nameID     uint16
	value      string
}

func buildSyntheticNameTable(recs []syntheticNameRec) []byte {
	var strBuf bytes.Buffer
	type encodedRec struct {
		platformID uint16
		encodingID uint16
		languageID uint16
		nameID     uint16
		offset     uint16
		length     uint16
	}
	encoded := make([]encodedRec, 0, len(recs))
	for _, r := range recs {
		off := uint16(strBuf.Len())
		var raw []byte
		if r.platformID == 1 {
			raw = []byte(r.value)
		} else {
			u16 := utf16.Encode([]rune(r.value))
			raw = make([]byte, len(u16)*2)
			for i, v := range u16 {
				binary.BigEndian.PutUint16(raw[i*2:], v)
			}
		}
		strBuf.Write(raw)
		encoded = append(encoded, encodedRec{
			platformID: r.platformID,
			encodingID: r.encodingID,
			languageID: r.languageID,
			nameID:     r.nameID,
			offset:     off,
			length:     uint16(len(raw)),
		})
	}

	stringOffset := uint16(6 + len(encoded)*12)
	var out bytes.Buffer
	_ = binary.Write(&out, binary.BigEndian, uint16(0)) // format
	_ = binary.Write(&out, binary.BigEndian, uint16(len(encoded)))
	_ = binary.Write(&out, binary.BigEndian, stringOffset)
	for _, e := range encoded {
		_ = binary.Write(&out, binary.BigEndian, e.platformID)
		_ = binary.Write(&out, binary.BigEndian, e.encodingID)
		_ = binary.Write(&out, binary.BigEndian, e.languageID)
		_ = binary.Write(&out, binary.BigEndian, e.nameID)
		_ = binary.Write(&out, binary.BigEndian, e.length)
		_ = binary.Write(&out, binary.BigEndian, e.offset)
	}
	out.Write(strBuf.Bytes())
	return out.Bytes()
}

func buildSyntheticOS2Table(weight uint16, fsSelection uint16) []byte {
	b := make([]byte, 68)
	binary.BigEndian.PutUint16(b[4:6], weight)
	binary.BigEndian.PutUint16(b[62:64], fsSelection)
	return b
}

func buildSyntheticHeadTable(macStyle uint16) []byte {
	b := make([]byte, 54)
	binary.BigEndian.PutUint16(b[44:46], macStyle)
	return b
}

func buildSyntheticSFNT(sig []byte, tables map[string][]byte) []byte {
	tags := make([]string, 0, len(tables))
	for k := range tables {
		tags = append(tags, k)
	}
	slices.Sort(tags)

	numTables := len(tags)
	headerLen := 12 + numTables*16
	var payload bytes.Buffer
	type dirRec struct {
		tag    string
		offset uint32
		length uint32
	}
	recs := make([]dirRec, 0, numTables)
	for _, tag := range tags {
		data := tables[tag]
		off := uint32(headerLen + payload.Len())
		recs = append(recs, dirRec{tag: tag, offset: off, length: uint32(len(data))})
		payload.Write(data)
		for payload.Len()%4 != 0 {
			payload.WriteByte(0)
		}
	}

	var out bytes.Buffer
	out.Write(sig[:4])
	_ = binary.Write(&out, binary.BigEndian, uint16(numTables))
	_ = binary.Write(&out, binary.BigEndian, uint16(0))
	_ = binary.Write(&out, binary.BigEndian, uint16(0))
	_ = binary.Write(&out, binary.BigEndian, uint16(0))
	for _, r := range recs {
		out.WriteString(r.tag[:4])
		_ = binary.Write(&out, binary.BigEndian, uint32(0)) // checksum
		_ = binary.Write(&out, binary.BigEndian, r.offset)
		_ = binary.Write(&out, binary.BigEndian, r.length)
	}
	out.Write(payload.Bytes())
	return out.Bytes()
}

func buildSyntheticTTC(fonts [][]byte) []byte {
	// Place TTC header, then each SFNT header+dir with table offsets adjusted to absolute TTC offsets.
	ttcHeaderSize := 12 + len(fonts)*4
	out := make([]byte, ttcHeaderSize)
	copy(out[:4], []byte("ttcf"))
	binary.BigEndian.PutUint32(out[4:8], 0x00010000)
	binary.BigEndian.PutUint32(out[8:12], uint32(len(fonts)))

	var body bytes.Buffer
	for idx, sfnt := range fonts {
		fontStart := uint32(ttcHeaderSize + body.Len())
		binary.BigEndian.PutUint32(out[12+idx*4:16+idx*4], fontStart)

		// Copy SFNT and shift all table offsets by fontStart.
		shifted := append([]byte(nil), sfnt...)
		numTables := int(binary.BigEndian.Uint16(shifted[4:6]))
		for t := 0; t < numTables; t++ {
			offPos := 12 + t*16 + 8
			oldOff := binary.BigEndian.Uint32(shifted[offPos : offPos+4])
			binary.BigEndian.PutUint32(shifted[offPos:offPos+4], oldOff+fontStart)
		}
		body.Write(shifted)
		for body.Len()%4 != 0 {
			body.WriteByte(0)
		}
	}
	return append(out, body.Bytes()...)
}

func buildSyntheticWOFF1(tables map[string][]byte) []byte {
	tags := make([]string, 0, len(tables))
	for k := range tables {
		tags = append(tags, k)
	}
	slices.Sort(tags)

	headerLen := 44 + len(tags)*20
	var payload bytes.Buffer
	type woffRec struct {
		tag     string
		offset  uint32
		compLen uint32
		origLen uint32
	}
	recs := make([]woffRec, 0, len(tags))
	for _, tag := range tags {
		orig := tables[tag]
		var zbuf bytes.Buffer
		zw := zlib.NewWriter(&zbuf)
		_, _ = zw.Write(orig)
		_ = zw.Close()
		comp := zbuf.Bytes()
		off := uint32(headerLen + payload.Len())
		recs = append(recs, woffRec{
			tag:     tag,
			offset:  off,
			compLen: uint32(len(comp)),
			origLen: uint32(len(orig)),
		})
		payload.Write(comp)
		for payload.Len()%4 != 0 {
			payload.WriteByte(0)
		}
	}

	var out bytes.Buffer
	out.WriteString("wOFF")
	out.Write([]byte{0x00, 0x01, 0x00, 0x00}) // flavor
	_ = binary.Write(&out, binary.BigEndian, uint32(headerLen+payload.Len()))
	_ = binary.Write(&out, binary.BigEndian, uint16(len(tags)))
	// Pad remaining 30 bytes of 44-byte WOFF header.
	out.Write(make([]byte, 30))
	for _, r := range recs {
		out.WriteString(r.tag[:4])
		_ = binary.Write(&out, binary.BigEndian, r.offset)
		_ = binary.Write(&out, binary.BigEndian, r.compLen)
		_ = binary.Write(&out, binary.BigEndian, r.origLen)
		_ = binary.Write(&out, binary.BigEndian, uint32(0))
	}
	out.Write(payload.Bytes())
	return out.Bytes()
}

func TestParseFontMetadata_SFNT_WOFF1_TTC(t *testing.T) {
	// 1. OTF with Typographic Family, GDI Semibold Family, and Japanese localized family name.
	otf := buildSyntheticSFNT([]byte("OTTO"), map[string][]byte{
		"name": buildSyntheticNameTable([]syntheticNameRec{
			{platformID: 3, encodingID: 1, languageID: 0x0409, nameID: 1, value: "Cronos Pro Semibold"},
			{platformID: 3, encodingID: 1, languageID: 0x0409, nameID: 16, value: "Cronos Pro"},
			{platformID: 3, encodingID: 1, languageID: 0x0411, nameID: 1, value: "クロノス プロ"},
			{platformID: 3, encodingID: 1, languageID: 0x0409, nameID: 4, value: "Cronos Pro Semibold Italic"},
			{platformID: 3, encodingID: 1, languageID: 0x0409, nameID: 6, value: "CronosPro-SemiboldIt"},
		}),
		"OS/2": buildSyntheticOS2Table(600, 0x0001), // Semibold + Italic
		"head": buildSyntheticHeadTable(0x0002),
	})

	faces := ParseFontMetadata(otf, "random_name.otf")
	if len(faces) != 1 {
		t.Fatalf("expected 1 face, got %d", len(faces))
	}
	f := faces[0]
	if f.Weight != 600 || !f.Italic {
		t.Fatalf("expected weight=600 italic=true, got weight=%d italic=%v", f.Weight, f.Italic)
	}
	for _, want := range []string{"Cronos Pro Semibold", "Cronos Pro", "クロノス プロ"} {
		if !slices.Contains(f.Families, want) {
			t.Errorf("expected family %q in %+v", want, f.Families)
		}
	}
	if !slices.Contains(f.FullNames, "Cronos Pro Semibold Italic") {
		t.Errorf("expected full name in %+v", f.FullNames)
	}
	if !slices.Contains(f.PostScriptNames, "CronosPro-SemiboldIt") {
		t.Errorf("expected PS name in %+v", f.PostScriptNames)
	}

	// 2. WOFF 1.0 with zlib-compressed tables.
	woff := buildSyntheticWOFF1(map[string][]byte{
		"name": buildSyntheticNameTable([]syntheticNameRec{
			{platformID: 3, encodingID: 1, languageID: 0x0409, nameID: 1, value: "Gandhi Sans"},
			{platformID: 3, encodingID: 1, languageID: 0x0409, nameID: 4, value: "Gandhi Sans Bold"},
		}),
		"OS/2": buildSyntheticOS2Table(700, 0x0020),
	})
	wFaces := ParseFontMetadata(woff, "gandhi.woff")
	if len(wFaces) != 1 || !slices.Contains(wFaces[0].Families, "Gandhi Sans") || wFaces[0].Weight != 700 || wFaces[0].Italic {
		t.Fatalf("unexpected WOFF1 parse result: %+v", wFaces)
	}

	// 3. TTC collection with 2 faces + ExtractTTCFont standalone extraction.
	ttf1 := buildSyntheticSFNT([]byte{0x00, 0x01, 0x00, 0x00}, map[string][]byte{
		"name": buildSyntheticNameTable([]syntheticNameRec{
			{platformID: 3, encodingID: 1, languageID: 0x0409, nameID: 1, value: "MS Gothic"},
			{platformID: 3, encodingID: 1, languageID: 0x0411, nameID: 1, value: "ＭＳ ゴシック"},
		}),
		"OS/2": buildSyntheticOS2Table(400, 0x0040),
	})
	ttf2 := buildSyntheticSFNT([]byte{0x00, 0x01, 0x00, 0x00}, map[string][]byte{
		"name": buildSyntheticNameTable([]syntheticNameRec{
			{platformID: 3, encodingID: 1, languageID: 0x0409, nameID: 1, value: "MS PGothic"},
		}),
		"OS/2": buildSyntheticOS2Table(400, 0x0040),
	})
	ttc := buildSyntheticTTC([][]byte{ttf1, ttf2})
	ttcFaces := ParseFontMetadata(ttc, "msgothic.ttc")
	if len(ttcFaces) != 2 {
		t.Fatalf("expected 2 TTC faces, got %d: %+v", len(ttcFaces), ttcFaces)
	}
	if ttcFaces[0].CollectionIndex != 0 || !slices.Contains(ttcFaces[0].Families, "MS Gothic") || !slices.Contains(ttcFaces[0].Families, "ＭＳ ゴシック") {
		t.Fatalf("unexpected TTC face 0: %+v", ttcFaces[0])
	}
	if ttcFaces[1].CollectionIndex != 1 || !slices.Contains(ttcFaces[1].Families, "MS PGothic") {
		t.Fatalf("unexpected TTC face 1: %+v", ttcFaces[1])
	}

	extracted, err := ExtractTTCFont(ttc, 1)
	if err != nil {
		t.Fatalf("ExtractTTCFont(1) failed: %v", err)
	}
	reParsed := ParseFontMetadata(extracted, "extracted.ttf")
	if len(reParsed) != 1 || !slices.Contains(reParsed[0].Families, "MS PGothic") {
		t.Fatalf("re-parsed extracted TTC face unexpected: %+v", reParsed)
	}
}

func TestDiscoverSubtitleFonts_LayoutsAndBoundaries(t *testing.T) {
	root := t.TempDir()
	// Layout:
	// /root/Fonts/SharedParent.ttf
	// /root/Season1/Fonts/SeasonFont.otf
	// /root/Season1/Ep01/Episode_01.mp4
	// /root/Season1/Ep01/SameDir.ttf
	// /root/Season1/Ep01/Fonts/SubPack/NestedFont.otf
	// /root/Season1/Ep01/Subs/Episode_01/2_Indonesian.ass
	// /root/Season1/Ep01/Subs/Episode_01/Fonts/SubSpecific.ttf
	// /root/Season1/Ep01/SecretFonts/Denied.ttf  (denied by canRead)

	makeFont := func(family string) []byte {
		return buildSyntheticSFNT([]byte{0x00, 0x01, 0x00, 0x00}, map[string][]byte{
			"name": buildSyntheticNameTable([]syntheticNameRec{
				{platformID: 3, encodingID: 1, languageID: 0x0409, nameID: 1, value: family},
			}),
			"OS/2": buildSyntheticOS2Table(400, 0x0040),
		})
	}

	mustWrite := func(rel string, data []byte) {
		full := filepath.Join(root, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(full, data, 0o644); err != nil {
			t.Fatal(err)
		}
	}

	mustWrite("Fonts/TooHigh.ttf", makeFont("Too High Font"))
	mustWrite("Season1/Fonts/SeasonFont.otf", makeFont("Season Shared Font"))
	mustWrite("Season1/Ep01/Episode_01.mp4", []byte("mp4"))
	mustWrite("Season1/Ep01/SameDir.ttf", makeFont("Same Dir Font"))
	mustWrite("Season1/Ep01/Fonts/SubPack/NestedFont.otf", makeFont("Nested Ep Font"))
	mustWrite("Season1/Ep01/Subs/Episode_01/2_Indonesian.ass", []byte("[Script Info]\n"))
	mustWrite("Season1/Ep01/Subs/Episode_01/Fonts/SubSpecific.ttf", makeFont("Sub Specific Font"))
	mustWrite("Season1/Ep01/SecretFonts/Denied.ttf", makeFont("Denied Font"))

	epAbs := filepath.Join(root, "Season1", "Ep01", "Episode_01.mp4")
	epVirt := "/Season1/Ep01/Episode_01.mp4"
	subs := DiscoverSidecarSubtitles(epAbs, epVirt)

	// 1. Authenticated user with mount root boundary & canRead blocking SecretFonts.
	canRead := func(vp string) bool {
		return vp != "/Season1/Ep01/SecretFonts" && vp != "/Season1/Ep01/SecretFonts/Denied.ttf"
	}
	fonts := DiscoverSubtitleFonts(epAbs, epVirt, root, subs, canRead)
	foundFamilies := map[string]bool{}
	for _, f := range fonts {
		for _, fam := range f.Families {
			foundFamilies[fam] = true
		}
	}
	for _, want := range []string{"Same Dir Font", "Nested Ep Font", "Sub Specific Font", "Season Shared Font"} {
		if !foundFamilies[want] {
			t.Errorf("expected discovered font family %q; got %+v", want, fonts)
		}
	}
	if foundFamilies["Denied Font"] {
		t.Errorf("canRead denied font should not be discovered: %+v", fonts)
	}
	if foundFamilies["Too High Font"] {
		t.Errorf("grandparent font outside immediate parent should not be discovered: %+v", fonts)
	}

	// 2. Single-file public share boundary (boundaryRootAbs == videoDir): must NOT include Season1/Fonts!
	singleShareFonts := DiscoverSubtitleFonts(epAbs, epVirt, filepath.Dir(epAbs), subs, nil)
	for _, f := range singleShareFonts {
		if slices.Contains(f.Families, "Season Shared Font") {
			t.Errorf("single-file share boundary violated: parent font leaked: %+v", f)
		}
	}

	// 3. DiscoverFontsAroundPath for a manually selected subtitle file & a manually selected folder.
	manualSubAbs := filepath.Join(root, "Season1", "Ep01", "Subs", "Episode_01", "2_Indonesian.ass")
	aroundSub := DiscoverFontsAroundPath(manualSubAbs, "/Season1/Ep01/Subs/Episode_01/2_Indonesian.ass", root, false, nil)
	if len(aroundSub) != 1 || !slices.Contains(aroundSub[0].Families, "Sub Specific Font") {
		t.Fatalf("expected Sub Specific Font around manual sub, got %+v", aroundSub)
	}

	manualDirAbs := filepath.Join(root, "Season1", "Fonts")
	aroundDir := DiscoverFontsAroundPath(manualDirAbs, "/Season1/Fonts", root, true, nil)
	if len(aroundDir) != 1 || !slices.Contains(aroundDir[0].Families, "Season Shared Font") {
		t.Fatalf("expected Season Shared Font in manual font dir, got %+v", aroundDir)
	}
}
