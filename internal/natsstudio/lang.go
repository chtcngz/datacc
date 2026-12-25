package natsstudio

var turkish = map[string]string{
	"Existing messages may expire immediately. Stop concurrent writers before applying.": "Var olan mesajların süresi hemen dolabilir. Uygulamadan önce aynı anda yazanları durdurun.",
	"Studio cannot list streams or consumers kept as a single replica on this peer. NATS can recreate such streams empty on another peer, with the same name and creation time, so the loss is not visible afterwards. Check every account before removing it.": "Studio, bu düğümde tek kopya olarak tutulan stream'leri ve consumer'ları listeleyemez. NATS böyle stream'leri başka bir düğümde aynı ad ve oluşturma zamanıyla boş olarak yeniden oluşturabilir; kayıp sonradan görünmez. Kaldırmadan önce her hesabı kontrol edin.",
}

// translated is the text in the panel's language, else in English.
func translated(lang, text string) string {
	if t := turkish[text]; lang == "tr" && t != "" {
		return t
	}
	return text
}
