-- Short'un ilk saniyelerinde ekranda görünen yazı (seslendirilen ilk cümleden farklı kelimeler)
alter table shorts add column if not exists on_screen_text text;
