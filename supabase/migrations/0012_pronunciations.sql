-- Seslendirmede yabancı isim / kısaltma okunuşları: {"IMDb": "ay em di bi", ...} (yalnızca TTS'e uygulanır)
alter table scripts add column if not exists pronunciations jsonb;
