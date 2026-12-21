// Package imagemeta strips privacy-sensitive metadata (EXIF / XMP / IPTC /
// comment / PNG text chunks / WebP metadata chunks) from JPEG, PNG and WebP
// bytes. It never re-encodes pixels: kept image data is copied byte-for-byte,
// so resolution and pixel content stay unchanged. If the bytes are malformed
// or the format is not supported, Sanitize returns an error so callers can
// fail closed instead of silently passing an image through.
package imagemeta

import (
	"bytes"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"hash/crc32"
)

var (
	// ErrUnsupportedFormat means the bytes are not a JPEG/PNG/WebP image.
	ErrUnsupportedFormat = errors.New("unsupported_image_format")
	// ErrInvalidImage means the image container is malformed and cannot be
	// safely segmented; callers must treat this as a failed cleanup.
	ErrInvalidImage = errors.New("invalid_image_bytes")
)

var pngSignature = []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1A, '\n'}

// Result is the outcome of a metadata cleanup.
type Result struct {
	// Format is one of "jpeg", "png", "webp".
	Format string
	// Sanitized is the cleaned image bytes; pixel data is unchanged.
	Sanitized []byte
	// SanitizedSHA256 is the hex SHA-256 of Sanitized.
	SanitizedSHA256 string
	// Removed lists the metadata segments/chunks that were stripped, e.g.
	// "jpeg:app1-exif", "png:tEXt", "webp:exif".
	Removed []string
}

// DetectFormat returns "jpeg", "png", "webp" for recognized image bytes, or
// "" otherwise.
func DetectFormat(data []byte) string {
	switch {
	case len(data) >= 3 && data[0] == 0xFF && data[1] == 0xD8 && data[2] == 0xFF:
		return "jpeg"
	case len(data) >= 8 && bytes.Equal(data[:8], pngSignature):
		return "png"
	case len(data) >= 12 && string(data[:4]) == "RIFF" && string(data[8:12]) == "WEBP":
		return "webp"
	}
	return ""
}

// IsImage reports whether data is a recognized JPEG/PNG/WebP image.
func IsImage(data []byte) bool {
	return DetectFormat(data) != ""
}

// Sanitize strips metadata from one image. It does not re-encode pixels.
func Sanitize(data []byte) (*Result, error) {
	if len(data) == 0 {
		return nil, ErrInvalidImage
	}
	switch DetectFormat(data) {
	case "jpeg":
		return sanitizeJPEG(data)
	case "png":
		return sanitizePNG(data)
	case "webp":
		return sanitizeWebP(data)
	}
	return nil, ErrUnsupportedFormat
}

func isExifPayload(payload []byte) bool {
	return bytes.HasPrefix(payload, []byte("Exif\x00\x00"))
}

func isXMPPayload(payload []byte) bool {
	return bytes.HasPrefix(payload, []byte("http://ns.adobe.com/xap/1.0/"))
}

func sanitizeJPEG(data []byte) (*Result, error) {
	if len(data) < 4 || data[0] != 0xFF || data[1] != 0xD8 {
		return nil, ErrInvalidImage
	}
	out := bytes.NewBuffer(make([]byte, 0, len(data)))
	out.Write(data[:2])
	removed := []string{}
	i := 2
	for i < len(data) {
		if i+1 >= len(data) || data[i] != 0xFF {
			return nil, ErrInvalidImage
		}
		marker := data[i+1]
		i += 2
		switch marker {
		case 0xD9: // EOI
			out.WriteByte(0xFF)
			out.WriteByte(0xD9)
			return finish("jpeg", out.Bytes(), removed)
		case 0xDA: // SOS: header length, then entropy-coded segment up to EOI.
			if i+2 > len(data) {
				return nil, ErrInvalidImage
			}
			segLen := int(binary.BigEndian.Uint16(data[i:]))
			if segLen < 2 || i+segLen > len(data) {
				return nil, ErrInvalidImage
			}
			out.Write(data[i-2 : i+segLen])
			i += segLen
			// Walk the entropy segment to EOI, honoring byte stuffing (FF 00)
			// and restart markers (FF D0..D7). Pixel data is copied untouched.
			entropyStart := i
			for i+1 < len(data) {
				if data[i] == 0xFF && data[i+1] == 0xD9 {
					out.Write(data[entropyStart:i])
					out.Write(data[i : i+2])
					return finish("jpeg", out.Bytes(), removed)
				}
				if data[i] == 0xFF {
					marker := data[i+1]
					if marker == 0x00 || (marker >= 0xD0 && marker <= 0xD7) {
						i += 2
						continue
					}
					return nil, ErrInvalidImage
				}
				i++
			}
			return nil, ErrInvalidImage
		}
		if i+2 > len(data) {
			return nil, ErrInvalidImage
		}
		segLen := int(binary.BigEndian.Uint16(data[i:]))
		if segLen < 2 || i+segLen > len(data) {
			return nil, ErrInvalidImage
		}
		payload := data[i+2 : i+segLen]
		strip := false
		switch marker {
		case 0xE1: // APP1: EXIF or XMP namespace.
			if isExifPayload(payload) || isXMPPayload(payload) {
				removed = append(removed, "jpeg:app1-exif")
				strip = true
			}
		case 0xED: // APP13: IPTC IIM.
			removed = append(removed, "jpeg:app13-iptc")
			strip = true
		case 0xFE: // COM comment.
			removed = append(removed, "jpeg:com")
			strip = true
		}
		if !strip {
			out.Write(data[i-2 : i+segLen])
		}
		i += segLen
	}
	return nil, ErrInvalidImage
}

func sanitizePNG(data []byte) (*Result, error) {
	if len(data) < 8 || !bytes.Equal(data[:8], pngSignature) {
		return nil, ErrInvalidImage
	}
	out := bytes.NewBuffer(make([]byte, 0, len(data)))
	out.Write(data[:8])
	removed := []string{}
	i := 8
	seenIEND := false
	for i < len(data) {
		if i+8 > len(data) {
			return nil, ErrInvalidImage
		}
		length := binary.BigEndian.Uint32(data[i:])
		chunkType := string(data[i+4 : i+8])
		end := i + 12 + int(length)
		if end > len(data) {
			return nil, ErrInvalidImage
		}
		switch chunkType {
		case "tEXt", "zTXt", "iTXt", "eXIf":
			removed = append(removed, "png:"+chunkType)
		default:
			out.Write(data[i:end])
		}
		if chunkType == "IEND" {
			seenIEND = true
		}
		i = end
	}
	if !seenIEND {
		return nil, ErrInvalidImage
	}
	return finish("png", out.Bytes(), removed)
}

func sanitizeWebP(data []byte) (*Result, error) {
	if len(data) < 12 || string(data[:4]) != "RIFF" || string(data[8:12]) != "WEBP" {
		return nil, ErrInvalidImage
	}
	out := bytes.NewBuffer(make([]byte, 0, len(data)))
	out.Write(data[:12])
	removed := []string{}
	i := 12
	for i < len(data) {
		if i+8 > len(data) {
			return nil, ErrInvalidImage
		}
		chunkType := string(data[i : i+4])
		size := binary.LittleEndian.Uint32(data[i+4:])
		start := i + 8
		end := start + int(size)
		if end > len(data) {
			return nil, ErrInvalidImage
		}
		switch chunkType {
		case "EXIF":
			removed = append(removed, "webp:exif")
		case "XMP ":
			removed = append(removed, "webp:xmp")
		default:
			out.Write(data[i:end])
		}
		if size%2 == 1 {
			end++ // chunks with odd size carry one padding byte.
			if end > len(data) {
				return nil, ErrInvalidImage
			}
		}
		i = end
	}
	return finish("webp", out.Bytes(), removed)
}

// VP8XDimensions returns the canvas width/height recorded in a VP8X chunk,
// when one is present. It is used by tests to assert dimensions survive
// cleanup; the VP8X chunk itself is kept byte-for-byte.
func VP8XDimensions(data []byte) (width, height int, ok bool) {
	if DetectFormat(data) != "webp" || len(data) < 12 {
		return 0, 0, false
	}
	i := 12
	for i+8 <= len(data) {
		chunkType := string(data[i : i+4])
		size := binary.LittleEndian.Uint32(data[i+4:])
		end := i + 8 + int(size)
		if end > len(data) {
			return 0, 0, false
		}
		if chunkType == "VP8X" && size >= 10 {
			payload := data[i+8:]
			width = int(uint32(payload[4])|uint32(payload[5])<<8|uint32(payload[6])<<16) + 1
			height = int(uint32(payload[7])|uint32(payload[8])<<8|uint32(payload[9])<<16) + 1
			return width, height, true
		}
		if size%2 == 1 {
			end++
		}
		i = end
	}
	return 0, 0, false
}

// PNGChunk builds one PNG chunk with a valid CRC32, for test fixtures.
func PNGChunk(chunkType string, payload []byte) []byte {
	var length [4]byte
	binary.BigEndian.PutUint32(length[:], uint32(len(payload)))
	out := bytes.NewBuffer(nil)
	out.Write(length[:])
	out.WriteString(chunkType)
	out.Write(payload)
	crc := crc32.Checksum(append([]byte(chunkType), payload...), crc32.MakeTable(crc32.IEEE))
	var crcBytes [4]byte
	binary.BigEndian.PutUint32(crcBytes[:], crc)
	out.Write(crcBytes[:])
	return out.Bytes()
}

func finish(format string, sanitized []byte, removed []string) (*Result, error) {
	sum := sha256.Sum256(sanitized)
	return &Result{
		Format:          format,
		Sanitized:       sanitized,
		SanitizedSHA256: hex.EncodeToString(sum[:]),
		Removed:         removed,
	}, nil
}
