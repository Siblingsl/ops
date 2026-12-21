package imagemeta

import (
	"bytes"
	"compress/zlib"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"strings"
	"testing"
)

func fixtureImage() *image.RGBA {
	img := image.NewRGBA(image.Rect(0, 0, 8, 8))
	for y := 0; y < 8; y++ {
		for x := 0; x < 8; x++ {
			img.SetRGBA(x, y, color.RGBA{R: uint8(x * 30), G: uint8(y * 30), B: 128, A: 255})
		}
	}
	return img
}

func rational(numerator, denominator uint32) []byte {
	var b [8]byte
	binary.LittleEndian.PutUint32(b[:4], numerator)
	binary.LittleEndian.PutUint32(b[4:], denominator)
	return b[:]
}

type tiffEntry struct {
	tag   uint16
	typ   uint16 // 2 = ASCII, 5 = RATIONAL
	count uint32
	value []byte
}

func buildEXIF(entries []tiffEntry) []byte {
	ifdLen := 2 + 12*len(entries) + 4
	poolOffset := 8 + ifdLen
	var pool bytes.Buffer
	var ifd bytes.Buffer
	var count [2]byte
	binary.LittleEndian.PutUint16(count[:], uint16(len(entries)))
	ifd.Write(count[:])
	for _, e := range entries {
		var tag [2]byte
		binary.LittleEndian.PutUint16(tag[:], e.tag)
		var typ [2]byte
		binary.LittleEndian.PutUint16(typ[:], e.typ)
		var cnt [4]byte
		binary.LittleEndian.PutUint32(cnt[:], e.count)
		ifd.Write(tag[:])
		ifd.Write(typ[:])
		ifd.Write(cnt[:])
		if len(e.value) <= 4 {
			var val [4]byte
			copy(val[:], e.value)
			ifd.Write(val[:])
		} else {
			var off [4]byte
			binary.LittleEndian.PutUint32(off[:], uint32(poolOffset+pool.Len()))
			ifd.Write(off[:])
			pool.Write(e.value)
		}
	}
	var next [4]byte
	ifd.Write(next[:])
	var out bytes.Buffer
	out.WriteString("II")
	out.Write([]byte{42, 0})
	var hdrOff [4]byte
	binary.LittleEndian.PutUint32(hdrOff[:], 8)
	out.Write(hdrOff[:])
	out.Write(ifd.Bytes())
	out.Write(pool.Bytes())
	return append([]byte("Exif\x00\x00"), out.Bytes()...)
}

func jpegSegment(marker byte, payload []byte) []byte {
	var length [2]byte
	binary.BigEndian.PutUint16(length[:], uint16(2+len(payload)))
	out := bytes.NewBuffer(nil)
	out.WriteByte(0xFF)
	out.WriteByte(marker)
	out.Write(length[:])
	out.Write(payload)
	return out.Bytes()
}

func buildJPEGWithMetadata(t *testing.T) []byte {
	t.Helper()
	var base bytes.Buffer
	if err := jpeg.Encode(&base, fixtureImage(), &jpeg.Options{Quality: 80}); err != nil {
		t.Fatal(err)
	}
	exif := buildEXIF([]tiffEntry{
		{tag: 0x013B, typ: 2, count: 15, value: []byte("Fixture Author")},
		{tag: 0x0002, typ: 5, count: 3, value: append(append(rational(36, 1), rational(0, 1)...), rational(0, 1)...)},
		{tag: 0x0003, typ: 5, count: 3, value: append(append(rational(120, 1), rational(0, 1)...), rational(0, 1)...)},
		{tag: 0x0001, typ: 2, count: 1, value: []byte("N")},
		{tag: 0x0004, typ: 2, count: 1, value: []byte("E")},
	})
	xmp := append([]byte("http://ns.adobe.com/xap/1.0/"), []byte("<x:xmpmeta>Fixture Author</x:xmpmeta>")...)
	iptc := []byte("Fixture IPTC record")
	comment := []byte("Fixture Comment")
	out := bytes.NewBuffer(nil)
	out.Write(base.Bytes()[:2]) // SOI
	out.Write(jpegSegment(0xE1, exif))
	out.Write(jpegSegment(0xE1, xmp))
	out.Write(jpegSegment(0xED, iptc))
	out.Write(jpegSegment(0xFE, comment))
	out.Write(base.Bytes()[2:])
	return out.Bytes()
}

func buildPNGWithText(t *testing.T) []byte {
	t.Helper()
	var base bytes.Buffer
	if err := png.Encode(&base, fixtureImage()); err != nil {
		t.Fatal(err)
	}
	orig := base.Bytes()
	iend := bytes.Index(orig, []byte("IEND"))
	if iend < 8 {
		t.Fatal("fixture PNG missing IEND")
	}
	head := orig[:iend-4]
	tail := orig[iend-4:]
	textPayload := []byte("Author\x00Fixture Author")
	textChunk := PNGChunk("tEXt", textPayload)
	var zbuf bytes.Buffer
	zw := zlib.NewWriter(&zbuf)
	if _, err := zw.Write([]byte("Fixture Comment")); err != nil {
		t.Fatal(err)
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	ztxtPayload := append([]byte("Comment\x00\x00"), zbuf.Bytes()...)
	ztxt := PNGChunk("zTXt", ztxtPayload)
	itxtPayload := []byte("Description\x00\x00\x00lang\x00Fixture Description\x00Fixture Description")
	itxt := PNGChunk("iTXt", itxtPayload)
	eexif := PNGChunk("eXIf", []byte("Exif\x00\x00Fixture GPS 36.0000 120.0000"))
	assembled := bytes.NewBuffer(nil)
	assembled.Write(head)
	assembled.Write(textChunk)
	assembled.Write(ztxt)
	assembled.Write(itxt)
	assembled.Write(eexif)
	assembled.Write(tail)
	return assembled.Bytes()
}

func buildWebPWithMetadata(t *testing.T) []byte {
	t.Helper()
	var vp8x [10]byte
	w, h := 4, 4
	vp8x[4] = byte(w - 1)
	vp8x[5] = byte((w - 1) >> 8)
	vp8x[6] = byte((w - 1) >> 16)
	vp8x[7] = byte(h - 1)
	vp8x[8] = byte((h - 1) >> 8)
	vp8x[9] = byte((h - 1) >> 16)
	exifPayload := []byte("Exif\x00\x00Fixture Author GPS 36.0000 120.0000")
	xmpPayload := []byte("<x:xmpmeta>Fixture Author</x:xmpmeta>")
	var body bytes.Buffer
	writeChunk := func(cc string, payload []byte) {
		body.WriteString(cc)
		var sz [4]byte
		binary.LittleEndian.PutUint32(sz[:], uint32(len(payload)))
		body.Write(sz[:])
		body.Write(payload)
		if len(payload)%2 == 1 {
			body.WriteByte(0)
		}
	}
	writeChunk("VP8X", vp8x[:])
	writeChunk("EXIF", exifPayload)
	writeChunk("XMP ", xmpPayload)
	var out bytes.Buffer
	out.WriteString("RIFF")
	var sz [4]byte
	binary.LittleEndian.PutUint32(sz[:], uint32(body.Len()))
	out.Write(sz[:])
	out.WriteString("WEBP")
	out.Write(body.Bytes())
	return out.Bytes()
}

func assertSecretGone(t *testing.T, data []byte, secrets ...string) {
	t.Helper()
	serialized := string(data)
	for _, secret := range secrets {
		if strings.Contains(serialized, secret) {
			t.Fatalf("metadata secret %q still present after cleanup: %s", secret, serialized)
		}
	}
}

func assertHashMatches(t *testing.T, result *Result) {
	t.Helper()
	sum := sha256.Sum256(result.Sanitized)
	if got := hex.EncodeToString(sum[:]); got != result.SanitizedSHA256 {
		t.Fatalf("sanitized sha256 mismatch: got %s, want %s", got, result.SanitizedSHA256)
	}
}

func pixelSnapshot(t *testing.T, data []byte) (image.Image, image.Config) {
	t.Helper()
	cfg, err := png.DecodeConfig(bytes.NewReader(data))
	if err != nil {
		jcfg, jerr := jpeg.DecodeConfig(bytes.NewReader(data))
		if jerr != nil {
			t.Fatalf("cannot decode config: png=%v jpeg=%v", err, jerr)
		}
		cfg = jcfg
	}
	img, err := png.Decode(bytes.NewReader(data))
	if err != nil {
		jimg, jerr := jpeg.Decode(bytes.NewReader(data))
		if jerr != nil {
			t.Fatalf("cannot decode image: png=%v jpeg=%v", err, jerr)
		}
		img = jimg
	}
	return img, cfg
}

func samePixels(t *testing.T, before, after image.Image) {
	t.Helper()
	b := before.Bounds()
	a := after.Bounds()
	if b != a {
		t.Fatalf("pixel bounds changed: before %v, after %v", b, a)
	}
	for y := b.Min.Y; y < b.Max.Y; y++ {
		for x := b.Min.X; x < b.Max.X; x++ {
			br, bg, bb, ba := before.At(x, y).RGBA()
			ar, ag, ab, aa := after.At(x, y).RGBA()
			if br != ar || bg != ag || bb != ab || ba != aa {
				t.Fatalf("pixel changed at (%d,%d): before %v, after %v", x, y,
					color.RGBA64{R: uint16(br), G: uint16(bg), B: uint16(bb), A: uint16(ba)},
					color.RGBA64{R: uint16(ar), G: uint16(ag), B: uint16(ab), A: uint16(aa)})
			}
		}
	}
}

func TestImagemetaJPEGStripsMetadataAndKeepsPixels(t *testing.T) {
	raw := buildJPEGWithMetadata(t)
	beforeImg, beforeCfg := pixelSnapshot(t, raw)

	result, err := Sanitize(raw)
	if err != nil {
		t.Fatal(err)
	}
	if result.Format != "jpeg" {
		t.Fatalf("format = %q, want jpeg", result.Format)
	}
	assertSecretGone(t, result.Sanitized, "Fixture Author", "Fixture Comment", "Fixture IPTC record", "Exif\x00\x00")
	removed := strings.Join(result.Removed, ",")
	for _, want := range []string{"jpeg:app1-exif", "jpeg:app13-iptc", "jpeg:com"} {
		if !strings.Contains(removed, want) {
			t.Fatalf("removed %q missing from %s", want, removed)
		}
	}
	afterImg, afterCfg := pixelSnapshot(t, result.Sanitized)
	if beforeCfg.Width != afterCfg.Width || beforeCfg.Height != afterCfg.Height {
		t.Fatalf("dimensions changed: before %dx%d, after %dx%d", beforeCfg.Width, beforeCfg.Height, afterCfg.Width, afterCfg.Height)
	}
	samePixels(t, beforeImg, afterImg)
	assertHashMatches(t, result)
}

func TestImagemetaPNGStripsTextChunksAndKeepsPixels(t *testing.T) {
	raw := buildPNGWithText(t)
	beforeImg, beforeCfg := pixelSnapshot(t, raw)

	result, err := Sanitize(raw)
	if err != nil {
		t.Fatal(err)
	}
	if result.Format != "png" {
		t.Fatalf("format = %q, want png", result.Format)
	}
	assertSecretGone(t, result.Sanitized, "Fixture Author", "Fixture Comment", "Fixture Description", "Exif\x00\x00")
	removed := strings.Join(result.Removed, ",")
	for _, want := range []string{"png:tEXt", "png:zTXt", "png:iTXt", "png:eXIf"} {
		if !strings.Contains(removed, want) {
			t.Fatalf("removed %q missing from %s", want, removed)
		}
	}
	afterImg, afterCfg := pixelSnapshot(t, result.Sanitized)
	if beforeCfg.Width != afterCfg.Width || beforeCfg.Height != afterCfg.Height {
		t.Fatalf("dimensions changed: before %dx%d, after %dx%d", beforeCfg.Width, beforeCfg.Height, afterCfg.Width, afterCfg.Height)
	}
	samePixels(t, beforeImg, afterImg)
	assertHashMatches(t, result)
}

func TestImagemetaWebPStripsMetadataAndKeepsVP8X(t *testing.T) {
	raw := buildWebPWithMetadata(t)
	wBefore, hBefore, okBefore := VP8XDimensions(raw)
	if !okBefore {
		t.Fatal("fixture WebP missing VP8X")
	}

	result, err := Sanitize(raw)
	if err != nil {
		t.Fatal(err)
	}
	if result.Format != "webp" {
		t.Fatalf("format = %q, want webp", result.Format)
	}
	assertSecretGone(t, result.Sanitized, "Fixture Author", "Exif\x00\x00")
	removed := strings.Join(result.Removed, ",")
	for _, want := range []string{"webp:exif", "webp:xmp"} {
		if !strings.Contains(removed, want) {
			t.Fatalf("removed %q missing from %s", want, removed)
		}
	}
	wAfter, hAfter, okAfter := VP8XDimensions(result.Sanitized)
	if !okAfter || wBefore != wAfter || hBefore != hAfter {
		t.Fatalf("VP8X dimensions changed: before %dx%d, after %dx%d", wBefore, hBefore, wAfter, hAfter)
	}
	// The VP8X chunk must be preserved byte-for-byte; pixel data is untouched.
	if !bytes.Equal(extractChunk(raw, "VP8X"), extractChunk(result.Sanitized, "VP8X")) {
		t.Fatal("VP8X chunk bytes differ after cleanup")
	}
	assertHashMatches(t, result)
}

func extractChunk(data []byte, chunkType string) []byte {
	if DetectFormat(data) != "webp" || len(data) < 12 {
		return nil
	}
	i := 12
	for i+8 <= len(data) {
		cc := string(data[i : i+4])
		size := binary.LittleEndian.Uint32(data[i+4:])
		end := i + 8 + int(size)
		if end > len(data) {
			return nil
		}
		if cc == chunkType {
			return data[i+8 : end]
		}
		if size%2 == 1 {
			end++
		}
		i = end
	}
	return nil
}

func TestImagemetaRejectsUnsupportedAndMalformed(t *testing.T) {
	if _, err := Sanitize([]byte("GIF89a")); err != ErrUnsupportedFormat {
		t.Fatalf("GIF should be unsupported, got %v", err)
	}
	if _, err := Sanitize(nil); err != ErrInvalidImage {
		t.Fatalf("empty bytes should be invalid, got %v", err)
	}
	malformedPNG := append([]byte(nil), pngSignature...)
	malformedPNG = append(malformedPNG, 0x00, 0x00, 0x00, 0x20, 'I', 'H', 'D', 'R') // oversized length
	if _, err := Sanitize(malformedPNG); err != ErrInvalidImage {
		t.Fatalf("malformed PNG should be invalid, got %v", err)
	}
}
