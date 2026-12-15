export { HttpTelegramClient } from './http-telegram.client';
export {
  INoopTelegramAnsweredCallback,
  INoopTelegramEditedMessage,
  INoopTelegramSentMessage,
  NoopTelegramClient,
} from './noop-telegram.client';
export {
  IDownloadedTelegramFile,
  IEditTelegramMessageInput,
  ISendTelegramMessageInput,
  ITelegramCallbackQuery,
  ITelegramChat,
  ITelegramClient,
  ITelegramFileAttachment,
  ITelegramFromUser,
  ITelegramInlineButton,
  ITelegramInlineKeyboardMarkup,
  ITelegramMessage,
  ITelegramPhotoSize,
  ITelegramStoredFileDescriptor,
  ITelegramUpdate,
  TELEGRAM_CLIENT,
} from './telegram-client.interface';
export { TelegramInfraModule } from './telegram-infra.module';
