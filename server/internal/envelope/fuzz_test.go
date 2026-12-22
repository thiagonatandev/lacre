package envelope

import "testing"

func FuzzVerifySignature(f *testing.F) {
	for _, v := range loadVectors(f) {
		f.Add(v.Envelope)
	}
	key, err := ParsePublicKey(loadVector(f, "valid-all-accepted").Session.PublicKey)
	if err != nil {
		f.Fatal(err)
	}
	f.Fuzz(func(t *testing.T, envelope string) {
		content, err := VerifySignature(envelope, key)
		if err != nil && (codeOf(t, err) != SignatureInvalid || content != nil) {
			t.Fatalf("content=%q err=%v", content, err)
		}
	})
}

func FuzzValidateContent(f *testing.F) {
	for _, v := range loadVectors(f) {
		key, err := ParsePublicKey(v.Session.PublicKey)
		if err != nil {
			f.Fatal(err)
		}
		if content, err := VerifySignature(v.Envelope, key); err == nil {
			f.Add(content, v.Image)
		}
	}
	session := loadVector(f, "valid-all-accepted").session()
	f.Fuzz(func(t *testing.T, content, image []byte) {
		c, err := ValidateContent(content, session, image)
		codeOf(t, err)
		if (c == nil) != (err != nil) {
			t.Fatalf("content=%v err=%v", c, err)
		}
	})
}
