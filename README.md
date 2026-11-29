# TMF-Moderasyon-Botu

## Render üzerinde kalıcı veri

Botun ayarları, Anti-Raid yedekleri, ticket kayıtları ve kullanıcı verileri `data/storage.json` dosyasında tutulur. Render'ın Free web servislerinde dosya sistemi kalıcı değildir; yeniden dağıtım, yeniden başlatma veya servisin uykuya geçmesi sonrasında bu dosya kaybolabilir.

Kalıcı depolama kullanmak için ücretli Render Web Service'e bir Persistent Disk ekle:
- Mount Path: `/var/data`
- Environment Variable: `DATA_DIR=/var/data`

Kod, `DATA_DIR` tanımlandığında JSON verisini bu dizinde saklar. Disk eklemeden yalnızca `DATA_DIR` değişkenini tanımlamak veriyi kalıcı yapmaz. Alternatif olarak harici, kalıcı bir veritabanı bağlanmalıdır.


## Güvenlik ve ortam değişkenleri

- `BOT_OWNER_ID`: Bot sahibinin sayısal Discord kullanıcı ID'si. Açılış bildirimleri ve `/tamyasakla` onay DM'leri bu hesaba gönderilir. Boş veya geçersizse ilgili özellik güvenli biçimde atlanır.
- `/tamyasakla`: Sunucu yöneticileri talep oluşturabilir; küresel ban yalnızca `BOT_OWNER_ID` hesabı DM üzerinden onay verirse uygulanır. Süresi dolan talepler açılışta ve yeni talep oluşturulurken temizlenir. Bekleyen talepler `Storage` içinde tutulur.
- `HEALTH_TOKEN` (isteğe bağlı): `/health` ve `/ready` herkese açık olarak yalnızca `ok`/`process`/`discord` (ve `status`) döner. Bot adı, sunucu sayısı, komut sayısı, bellek ve uptime gibi ayrıntıları görmek için bu değişkeni tanımlayıp istekte `X-Health-Token` başlığıyla gönderin (örn. `curl -H "X-Health-Token: <token>" https://<servis>/health`). Değişken yoksa ayrıntılı görünüm kapalıdır; Render sağlık kontrolü etkilenmez.
- **Yıkım Önleme** (`events/yikim-onleme.js`, `guardAktif` açık sunucularda): Anti-Raid saniyede 5+ işlem arar; bu ek katman elle/yavaş yapılan yıkımı (60 sn ve 10 dk kayan pencereler), birkaç hesaba bölünmüş saldırıyı ve bot kapalıyken olmuş yıkımı yakalar. **Şüpheli** (60 sn'de 4+ ya da 10 dk'da 8+ ağırlıklı işlem): log kanalında yönetici rolleri etiketlenir, sunucu sahibine ve `BOT_OWNER_ID`'ye DM gider, otomatik yedek **dondurulur** (`guardYedekBloke`) ve sağlam yedek arşivlenir; böylece hasarlı hâl yedeğin üstüne yazılmaz. **Saldırı** (60 sn'de 8+ ya da 10 dk'da 15+ yıkıcı işlem): yapanın tehlikeli rolleri alınır (bot ise atılır) ve dondurulmuş yedekten eksikler geri yüklenir. Sunucu sahibi ve `BOT_OWNER_ID` için ceza uygulanmaz, yalnızca uyarı gider. Yanlış alarmda alınan roller DM raporunda listelenir; yedeği serbest bırakmak için `/koruma yedek-al`. Dondurma, sakinlik (30 dk) sonrası yapı sağlıklıysa ya da 6 saat sonra kendiliğinden kalkar. Saldırgan başka bir koruma katmanı tarafından zaten banlanmış/atılmışsa ve yapı hâlâ yedekten eksikse (≥%10), 30 sn sonra **bir kez** geri yükleme denenir (yapan hâlâ sunucudaysa, yani bilinçli temizlik olabilirse, kanallar geri getirilmez). `events/korumasistemleri.js` ve `services/sunucuYedek.js` değiştirilmedi; yükleme sırası önemlidir (`index.js`'te `yikim-onleme.js`, `korumasistemleri.js`'ten önce).
- Anti-Raid'i açmadan önce bot rolünü, sunucudaki saldırı amaçlı kullanılabilecek yüksek yetkili rollerin üzerine taşı. `/koruma durum` eksik izinleri, rol sıralaması sorunlarını ve bloke olmuş kurtarma yedeğini gösterir.
- Anti-Raid, 1 saniye içinde aynı kullanıcıdan 5 korunan denetim işlemi algılandığında müdahale eder. Sunucu sahibine karşı botlar işlem yapamaz; bot rolünün üzerindeki roller de Discord hiyerarşisi nedeniyle yönetilemez.
- **Anti-Nuke** (`events/antinuke.js`), Anti-Raid'in 1 saniyelik hızlı eşiğini aşan yavaş "el ile patlatma" saldırılarını kapatır: 60 saniyelik kayan pencerede eşik aşımında saldırgan yasaklanır, birden fazla hesabın toplam yükü eşik × 2'yi geçerse tüm katılımcılar müdahale kapsamına girer. Bir yöneticiye admin rolü atanması veya mevcut bir role Administrator izni eklenmesi anında geri alınır ve yapan kişi yasaklanır. Otomatik geri yükleme yalnızca son yedek 2 saatten taze ise uygulanır; bayat yedekte yalnızca yasaklama ve bildirim yapılır.
- Anti-Nuke varsayılan olarak Anti-Raid Guard açıldığında birlikte etkinleşir. `/koruma antinuke` ile ayrı açılıp kapatılabilir, `/koruma antinuke-esik` ile eşik (5-50, varsayılan 10) ayarlanır. Toplu bakım yapan güvenilir yöneticiler `/koruma antinuke-guvenli-ekle` ile güvenli listeye eklenmelidir; sahip, bot ve güvenli listedeki kullanıcılar hiçbir zaman hedeflenmez.
- Anti-Raid Guard veya Anti-Nuke bir yönetici tarafından kapatıldığında sunucu sahibine kimin/ne zaman kapattığını bildiren DM gönderilir; "önce korumayı sustu kapat, sonra patlat" senaryosu görünür hale gelir.
- `/sureli-duyuru` komutu kaldırılmıştır. Yeniden dağıtım ve bot yeniden başlatıldığında zamanlayıcı gerektiren bir duyuru hizmeti çalışmaz.

## Application Emojis

Bot, `utils/emojis.js` üzerinden Discord Application Emojis'lerini yükler ve eşleşme bulunmadığında Unicode yedeklerini kullanır. Developer Portal → Applications → TMF → Emojis bölümüne şu adları yükle (dosya adlarıyla aynı): `tik`, `baarsz`, `uyari`, `koruma1`, `sil`, `yasaklandi`, `bilet`, `Ses`, `online`, `Ofline`, `megafon`, `tac`, `change`, `Discord_Link`, `global`, `Ping_Pong`, `last_yildirim`, `antena`, `uzaybot_kullanicilar`, `Paper`, `takviye`, `appEmoji_kategori`, `duration`, `riva_kilit`, `uzaybot_kanal`, `Yetkili`, `Logo_Boosts`, `elner_tarih`, `n_id`, `uzaybot_mesaj`, `RolsimgesiMasterNetworkz172`, `mor_yildiz`, `clip_board`, `rol`, `yeni`, `join_join`, `Leave_Leave`, `music`.


---

## GLM / AI geliştirici başlangıç notları

Bu bölüm, projede çalışacak GLM ve diğer kodlama ajanları için kısa devir teslimidir. **Kod değişikliğine başlamadan önce [AGENTS.md](./AGENTS.md) dosyasının tamamını oku; oradaki kurallar bu özetten önceliklidir.**

### Proje bilgileri
- Depo: https://github.com/aras737/TSA-Moderasyon-Botu
- Çalışma dalı: `audit-fixes`
- Açık PR: https://github.com/aras737/TSA-Moderasyon-Botu/pull/1
- Canlı servis: https://tsa-moderasyon-botu.onrender.com
- Render paneli: https://dashboard.render.com/web/srv-d7qngrgg4nts73c44d8g
- Teknoloji: Node.js 20, CommonJS, discord.js v14.
- Kullanıcıya görünen marka: **TMF**. Türkçe mesajlar ve mevcut embed/emoji tasarımı korunmalı.

### Kesin koruma kuralı
Aşağıdaki dosyalara hiçbir koşulda dokunma; düzenleme, biçimlendirme, taşıma, silme veya otomatik refactor kapsamına alma:
- `events/korumasistemleri.js`
- `services/sunucuYedek.js`

Bunlar Anti-Raid ve sunucu yedekleme sistemleridir. Kullanıcı açıkça başka bir talimat verse bile bu proje kuralı değiştirilmeden önce ayrıca teyit alınmalıdır.

### Kodlama standardı
Her görevde şu sırayı uygula: **araştır → planla → test yaz/çalıştır → en küçük güvenli değişikliği yap → diff incele → doğrula → raporla**.
- Önce ilgili komut, event, servis, çağıran dosya ve mevcut mimariyi incele.
- Gereksiz refactor ve bağımlılık eklemekten kaçın.
- CommonJS ve mevcut proje yardımcılarını kullan; özellikle `services/storage.js`, `utils/db.js`, `utils/interaction-registry.js` ve `utils/emojis.js`.
- TMF özel emojileri için uygun olduğunda `emoji('alias')` kullan; mevcut emoji eşleştirmelerini bozma.
- Yetki kontrollerini daima sunucu tarafında yap; rol hiyerarşisi, izinler, `allowedMentions`, hata yönetimi ve çift tıklama/idempotency durumlarını denetle.
- Token, API anahtarı veya başka sırları kaynak koda, loglara ya da commit'e koyma.

### Kalıcı buton ve embed panelleri
Bot yeniden başlatıldığında da çalışması gereken panellerde yalnızca bellekte yaşayan collector/closure kullanma. Etkileşimleri mevcut `index.js` interaction handler/registry mimarisinden yönlendir; gereken panel durumunu `services/storage.js` ile kalıcı sakla. Her işlemde kullanıcı yetkisini doğrula, süresi geçmiş/eksik state'i güvenli ele al ve aynı işlemin iki kez uygulanmasını önle. Embed güncellerken mevcut alanları, footer/timestamp ve bileşenleri yanlışlıkla kaybetme. Eski mesajlarda state yoksa yeniden panel kurulması gerektiğini raporla.

### Mevcut çalışma durumu
- `audit-fixes` dalında ECC esinli proje kuralları `AGENTS.md` dosyasına eklendi.
- Banlist ve Roblox grup listeleme panellerinde kalıcı etkileşim altyapısı için değişiklikler bu dalda bulunuyor.
- Bu değişikliklerin bulunduğu PR #1 henüz birleştirilmiş kabul edilmemeli; PR durumunu GitHub'dan kontrol et.
- Önceki CI çalışmasında `npm ci`, `npm run check` ve üretim bağımlılık denetimi başarılıydı; ancak her yeni commit için CI sonucunu yeniden kontrol et.
- README güncellemesi veya başka bir commit, tek başına canlıya dağıtım anlamına gelmez.

### Zorunlu doğrulama
Mümkün olduğunda şu kontrolleri çalıştır:
1. `npm ci`
2. `npm run check`
3. `npm audit --omit=dev --audit-level=moderate`
4. `git diff --check`
5. Tam diff incelemesi ve korunan iki dosyanın değişmediğinin doğrulanması.

Çalıştırılmayan testi başarılı gösterme. Son raporda değişen dosyaları, commit SHA/linkini, gerçek test çıktısını, CI durumunu, bilinen riskleri ve gereken manuel adımları yaz.

### Yetki sınırları
Kullanıcı açıkça istemedikçe PR'ı birleştirme, Render deploy başlatma, ortam değişkenlerini değiştirme veya üretimde yıkıcı işlem yapma. Kod değişikliklerini `audit-fixes` dalında tut ve ChatGPT'nin bağımsız incelemesi için diff/commit bağlantısını paylaş.
