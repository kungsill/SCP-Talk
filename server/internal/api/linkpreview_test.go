package api

import (
	"net"
	"net/url"
	"testing"

	"golang.org/x/text/encoding/charmap"
)

func TestPreviewOnlyPublicAddresses(t *testing.T) {
	for _, ip := range []string{"127.0.0.1", "10.1.2.3", "192.168.220.193", "172.16.0.1", "169.254.169.254", "100.64.1.1", "0.0.0.0", "::1", "fe80::1", "fc00::1"} {
		if publicIP(net.ParseIP(ip)) {
			t.Errorf("%s allowed", ip)
		}
	}
	for _, ip := range []string{"8.8.8.8", "142.250.1.1", "2001:4860:4860::8888"} {
		if !publicIP(net.ParseIP(ip)) {
			t.Errorf("%s refused", ip)
		}
	}
	for _, raw := range []string{"http://localhost/x", "http://192.168.1.1/", "ftp://example.com/", "http://intranet/", "http://user:pw@example.com/", "http://printer.local/"} {
		if _, err := previewTarget(raw); err == nil {
			t.Errorf("%s accepted", raw)
		}
	}
	if _, err := previewTarget("https://forms.gle/QhL6N3gWLgirYNNH6"); err != nil {
		t.Error(err)
	}
}

func TestParsePreview(t *testing.T) {
	u, _ := url.Parse("https://forms.gle/abc")
	final, _ := url.Parse("https://docs.google.com/forms/d/e/x/viewform")
	page := `<html><head><title>fallback</title>
<meta property="og:title" content="แบบยืนยันการลงทะเบียน PromptPay &amp; เลขประจำตัวประชาชน">
<meta content="แบบยืนยันการลงทะเบียน PromptPay ด้วยเลขประจำตัวประชาชน สังกัดสำนักงานสาธารณสุข" property='og:description'>
<meta property="og:image" content="/images/form.png"><meta property="og:site_name" content="Google Docs"></head><body>x</body></html>`
	p, img := parsePreview(page, u, final)
	if p == nil || p.Title != "แบบยืนยันการลงทะเบียน PromptPay & เลขประจำตัวประชาชน" || p.SiteName != "Google Docs" || p.Host != "docs.google.com" {
		t.Fatalf("%+v", p)
	}
	if img == nil || img.String() != "https://docs.google.com/images/form.png" {
		t.Fatal("image", img)
	}
	if p, _ := parsePreview("<html><head></head></html>", u, final); p != nil {
		t.Fatal("empty page gave a preview")
	}
	// A Thai page in TIS-620 (windows-874).
	thai, _ := charmap.Windows874.NewEncoder().String(`<head><meta charset="tis-620"><title>โรงพยาบาลสีชมพู</title></head>`)
	p, _ = parsePreview(decodePage([]byte(thai), "text/html"), u, final)
	if p == nil || p.Title != "โรงพยาบาลสีชมพู" {
		t.Fatalf("tis-620: %+v", p)
	}
}
