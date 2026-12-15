# Модель данных: Календарь и смены (`002-calendar-shifts`)

## 1. Изменения в Prisma-схеме

### Новое перечисление `RsvpStatus`
```prisma
enum RsvpStatus {
  PENDING
  ACCEPTED
  DECLINED
}
```

### Изменение модели `User`
Добавляется поле персонального токена подписки на `.ics`-фид и обратные связи:
```prisma
calendarToken String? @unique @db.VarChar(64)

createdEvents      ProjectEvent[]            @relation("EventCreator")
eventParticipations ProjectEventParticipant[]
```
- Токен генерируется лениво (при первом запросе `GET /calendar/subscription`) или перевыпускается (`POST /calendar/subscription/rotate`) как `crypto.randomBytes(32).toString('hex')` (256 бит энтропии, 64 hex-символа).

### Новая модель `ProjectEvent`
```prisma
model ProjectEvent {
  id          String   @id @default(uuid()) @db.Uuid
  projectId   String   @db.Uuid
  title       String   @db.VarChar(200)
  description String?
  location    String?  @db.VarChar(300)
  startAt     DateTime
  endAt       DateTime
  allDay      Boolean  @default(false)
  createdById String   @db.Uuid
  /// RFC 5545 SEQUENCE: увеличивается при каждом значимом обновлении события.
  sequence    Int      @default(0)
  createdAt   DateTime @default(now())
  updatedAt   DateTime @updatedAt

  project      Project                   @relation(fields: [projectId], references: [id], onDelete: Cascade)
  createdBy    User                      @relation("EventCreator", fields: [createdById], references: [id], onDelete: Restrict)
  participants ProjectEventParticipant[]

  @@index([projectId, startAt])
}
```

### Новая модель `ProjectEventParticipant`
```prisma
model ProjectEventParticipant {
  eventId     String     @db.Uuid
  userId      String     @db.Uuid
  rsvpStatus  RsvpStatus @default(PENDING)
  respondedAt DateTime?

  event ProjectEvent @relation(fields: [eventId], references: [id], onDelete: Cascade)
  user  User         @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@id([eventId, userId])
  @@index([userId])
}
```

---

## 2. Инварианты целостности и безопасности

1. **Участники события ⊆ участники проекта:** `EventsService` проверяет перед сохранением, что каждый `userId` из `participantIds` присутствует в `ProjectMember` для `projectId`.
2. **Очистка при исключении из проекта/студии:** при вызове `ProjectsRepository.removeMember` и `StudiosRepository.removeMember` записи `ProjectEventParticipant` удаляемого пользователя для соответствующих проектов удаляются внутри той же транзакции.
3. **Изоляция персонального `.ics`-фида:** `CalendarRepository.findFeedDataForUser(userId)` выбирает:
   - только `ProjectEvent`, где есть `participants: { some: { userId } }` И `project: { members: { some: { userId } } }`;
   - только `Task`, где `assigneeId: userId`, `deadline: { not: null }`, `stage: { not: Stage.DELIVERY }`? Нет: все задачи с `assigneeId: userId` и `deadline !== null` (включая статус этапа в описании), при условии `project: { members: { some: { userId } } }`.
4. **Инкремент `sequence`:** при любом `PATCH /projects/:id/events/:eventId`, меняющем `title`, `description`, `location`, `startAt`, `endAt` или `allDay`, `sequence` увеличивается на `+1`. При отмене (`DELETE`) инвайт `METHOD:CANCEL` формируется с `sequence + 1`.
