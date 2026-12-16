# Выкатка бета-версии «Хлопушки» (Docker + автоматический HTTPS)

## 1. Требования к серверу
- Ubuntu 24.04 LTS, от 2 vCPU / 4 ГБ RAM (+ 2 ГБ swap), диск 30 ГБ.
- Открыты входящие порты **80 (HTTP)** и **443 (HTTPS)** (и SSH 22).
- Установлены `git`, `docker`, `docker compose`.

## 2. Клонирование и настройка `.env`
```bash
git clone https://github.com/PAVLIN52/hlopushka.git
cd hlopushka
cp .env.example .env
```

Обязательные переменные в `.env` для продакшна/беты:
```env
# Домен (или бесплатный wildcard-домен через sslip.io, например 34-0-240-96.sslip.io)
APP_DOMAIN=34-0-240-96.sslip.io

# Пароль PostgreSQL и криптосекреты (сгенерируйте случайные через openssl rand -hex 32)
POSTGRES_USER=hlopushka
POSTGRES_PASSWORD=<случайный-пароль>
JWT_ACCESS_SECRET=<openssl rand -hex 32>
JWT_REFRESH_SECRET=<openssl rand -hex 32>
APP_ENCRYPTION_KEY=<openssl rand -hex 32>

# Google Drive OAuth2
GOOGLE_CLIENT_ID=<client_id>
GOOGLE_CLIENT_SECRET=<client_secret>

# Telegram-бот (long polling работает без дополнительной настройки webhook)
TELEGRAM_BOT_TOKEN=<токен от @BotFather>
TELEGRAM_BOT_USERNAME=<username_бота без @>
TELEGRAM_WEBHOOK_SECRET=<openssl rand -hex 32>
TELEGRAM_POLLING_ENABLED=true

# Gemini API (в регионе Варшава работает напрямую; при переезде в РБ задайте GEMINI_BASE_URL)
GEMINI_API_KEY=<ключ Google AI Studio>
GEMINI_MODEL=gemini-3.5-flash-lite
```

## 3. Настройка Google Cloud Console (для Google Диска)
В **Google Cloud Console → APIs & Services → Credentials → OAuth 2.0 Client ID**:
1. В **Authorized redirect URIs** добавьте:
   `https://<APP_DOMAIN>/api/storage/google/callback`
2. В **OAuth consent screen → Test users** добавьте Google-аккаунты руководителей, которые будут подключать Google Диск (или опубликуйте приложение).

## 4. Запуск и проверка
```bash
docker compose -f docker-compose.prod.yml up -d --build
docker compose -f docker-compose.prod.yml ps
curl -s https://<APP_DOMAIN>/api/health
```
Caddy сам получит TLS-сертификат Let's Encrypt за 10–30 секунд.

## 5. Обновление версии
```bash
cd ~/hlopushka
git pull origin main
docker compose -f docker-compose.prod.yml up -d --build
```
Миграции Prisma (`prisma migrate deploy`) применяются автоматически при старте контейнера `backend`.

## 6. Ежедневные бэкапы PostgreSQL
```bash
chmod +x deploy/backup-postgres.sh
(crontab -l 2>/dev/null; echo "30 3 * * * $HOME/hlopushka/deploy/backup-postgres.sh >> $HOME/hlopushka/backups/backup.log 2>&1") | crontab -
```
