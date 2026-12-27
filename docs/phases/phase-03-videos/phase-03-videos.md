# Phase 03 — Upload e Processamento de Vídeos

## Objective

Entregar o módulo de vídeos do StreamTube: upload de arquivos de até 10GB sem
travar a API (multipart pré-assinado direto ao object storage), processamento
assíncrono (extração de metadados + geração de thumbnail) por um worker dedicado,
streaming por range, download e URL única por vídeo — com a infraestrutura nova
(object storage, fila Redis e worker) subindo no Docker Compose e a Definition of
Done completa (testes + `tsc` + lint).

## Step Implementations

### SI-03.1 — Dependências, Config Namespaces e Infra no Compose

**Description:** Adicionar as bibliotecas e os serviços de infraestrutura da fase.

**Technical actions:**

- Instalar `@nestjs/bullmq`, `bullmq`, `ioredis` (fila) e `@aws-sdk/client-s3`,
  `@aws-sdk/s3-request-presigner` (storage).
- Adicionar `ffmpeg` à imagem em `Dockerfile.dev`.
- Criar os namespaces `src/config/storage.config.ts` e `src/config/queue.config.ts`
  (`registerAs`), carregados no `AppModule`.
- Estender `src/config/env.validation.ts` com `REDIS_*`, `S3_*`,
  `UPLOAD_PART_SIZE_MB`, `PRESIGNED_URL_EXPIRATION_SECONDS`, `WORKER_CONCURRENCY`
  (S3_ACCESS_KEY/S3_SECRET_KEY obrigatórios) e documentar em `.env.example`.
- No `compose.yaml`: serviço `redis` (healthcheck `redis-cli ping`), serviço
  `storage` (SeaweedFS, gateway S3 na 8333, identidade S3 em `seaweedfs/s3.json`,
  healthcheck no master) e serviço `video-worker` (mesma imagem, comando
  `start:worker:dev`). `nestjs-api` e `video-worker` dependem de `db`, `redis` e
  `storage` saudáveis.

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `src/config/env.validation.integration-spec.ts` | Integration | Schema aceita o env com as novas chaves obrigatórias e aplica defaults |
| (manual/DoD) `docker compose up -d --wait` | — | Todos os serviços sobem saudáveis |

**Dependencies:** —

**Acceptance criteria:**

- `docker compose up -d --build --wait` sobe `db`, `redis`, `storage`,
  `nestjs-api` e `video-worker` saudáveis.
- `ffmpeg`/`ffprobe` presentes no contêiner.
- O app valida o env com as novas variáveis.

---

### SI-03.2 — StorageService (cliente S3)

**Description:** Encapsular o acesso ao object storage S3-compatível.

**Technical actions:**

- `src/storage/storage.service.ts` com `S3Client` (AWS SDK v3,
  `requestChecksumCalculation: WHEN_REQUIRED`): `ensureBucket` (idempotente, com
  retry, no `onModuleInit`), `createMultipartUpload`, `presignUploadParts`,
  `completeMultipartUpload`, `abortMultipartUpload`, `headObject`,
  `getObjectRange`, `presignDownloadUrl`, `putObject`, `downloadToFile` (stream),
  `downloadToBuffer`.
- `src/storage/storage.module.ts` exportando o serviço.

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `src/storage/storage.service.integration-spec.ts` | Integration | Multipart pré-assinado round-trip, range byte-exato, download pré-assinado, put/head |

**Dependencies:** SI-03.1

**Acceptance criteria:**

- Um arquivo enviado por URL pré-assinada multipart é concluído e lido de volta
  íntegro no storage.
- `getObjectRange` devolve exatamente os bytes pedidos.
- A URL pré-assinada de download serve o arquivo.

---

### SI-03.3 — QueueModule (BullMQ)

**Description:** Conexão compartilhada da fila para produtor e consumidor.

**Technical actions:**

- `src/queue/queue.module.ts` com `BullModule.forRootAsync` (connection via
  `queueConfig`, `defaultJobOptions`: `attempts: 3`, backoff exponencial), exportando
  `BullModule`.
- `src/videos/videos.constants.ts` com `VIDEO_QUEUE`, `VIDEO_PROCESS_JOB` e o tipo
  `ProcessVideoJobData`.

**Tests:** coberto indiretamente por SI-03.4 (enfileiramento) e SI-03.6 (consumo).

**Dependencies:** SI-03.1

**Acceptance criteria:** o módulo registra a conexão Redis e permite `registerQueue`.

---

### SI-03.4 — Entidade Video, Migration e Endpoints de Upload

**Description:** Persistência do vídeo e o fluxo de upload (iniciar/concluir).

**Technical actions:**

- `src/videos/entities/video.entity.ts` — `@Entity('videos')` (ver Data Model).
- `src/videos/public-id.util.ts` — `generatePublicId` base62 (`crypto`).
- Migration `CreateVideos` (`npm run migration:generate`), revisada.
- DTOs: `create-video.dto.ts` (`title`, `contentType` `video/*`, `sizeBytes`
  1..10GB) e `complete-upload.dto.ts` (`parts[]` com `partNumber`/`etag`).
- `src/videos/videos.exceptions.ts` — `VideoNotFoundException` (404),
  `ChannelNotFoundException` (404), `UploadNotPendingException` (409),
  `VideoNotReadyException` (409), estendendo `DomainException`.
- `src/videos/videos.service.ts` — `initiateUpload` (resolve o canal, cria o
  rascunho com `public_id` único + retry, cria o multipart, pré-assina as partes),
  `completeUpload` (valida posse/estado, conclui o multipart, marca `processing`,
  enfileira), `listChannelVideos`, `findByPublicId`.
- `src/videos/videos.controller.ts` — `POST /videos`, `POST /videos/:id/complete`,
  `GET /videos`.
- `src/videos/videos.module.ts` — `forFeature([Video, Channel])`, `StorageModule`,
  `QueueModule`, `registerQueue`; registrado no `AppModule`.

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `src/videos/public-id.util.spec.ts` | Unit | Tamanho, alfabeto url-safe, ausência de colisão |
| `src/videos/videos.service.spec.ts` | Unit | Transições de status, exceções, nº de partes |
| `src/videos/entities/video.entity.integration-spec.ts` | Integration | Default status, `public_id` único, bigint→number, jsonb, enum |
| `src/videos/videos.service.integration-spec.ts` | Integration | Rascunho no initiate; objeto montado + `processing` no complete |

**Dependencies:** SI-03.2, SI-03.3

**Acceptance criteria:**

- `npm run migration:run` cria a tabela `videos` ligada a `channels`.
- `POST /videos` (autenticado) cria o rascunho e devolve as partes pré-assinadas.
- `POST /videos/:id/complete` conclui e move para `processing`, enfileirando o job.
- Concluir um vídeo que não está `draft` → `409`; de outro usuário → `404`.

---

### SI-03.5 — Endpoints Públicos de Reprodução

**Description:** Metadados, streaming por range, download e thumbnail (anônimos).

**Technical actions:**

- `src/videos/range.util.ts` — `parseRangeHeader` (closed/open/suffix, inválido→null).
- `VideosService`: `resolvePlayable` (exige `ready`), `sourceSize`, `openSourceRange`,
  `downloadUrl`, `openThumbnail`.
- `VideosController` (`@Public()`): `GET /videos/:publicId` (metadados),
  `GET /videos/:publicId/stream` (206/200 com `Accept-Ranges`/`Content-Range`, pipe),
  `GET /videos/:publicId/download` (302 → pré-assinada), `GET /videos/:publicId/thumbnail`.
- `src/videos/dto/video-response.dto.ts` — serializa sem vazar `storage_key`/`upload_id`,
  com URLs de conveniência.

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `src/videos/range.util.spec.ts` | Unit | Range fechado/aberto/sufixo, inversão, overflow, malformado |
| `test/videos.e2e-spec.ts` | E2E | Metadados; stream 200 + 206 (Content-Range exato); download 302; `409` em não-ready |

**Dependencies:** SI-03.4

**Acceptance criteria:**

- `GET /stream` sem `Range` → `200` com `Content-Length`; com `Range` → `206` com
  `Content-Range` e corpo do tamanho pedido.
- `GET /download` → `302` com `Location` pré-assinada.
- Streaming/download de um vídeo não-`ready` → `409`.

---

### SI-03.6 — Pipeline de Processamento e Worker

**Description:** Extração de metadados, thumbnail e o worker consumidor.

**Technical actions:**

- `src/videos/processing/ffmpeg.service.ts` — `FfmpegService` (`probe`,
  `generateThumbnail` via `execFile`).
- `src/videos/processing/video-processing.service.ts` — `VideoProcessingService`:
  baixa a fonte para disco (stream), roda probe + thumbnail, sobe o thumbnail,
  `markReady`. Limpa o diretório temporário no `finally`.
- `src/videos/processing/video.processor.ts` — `@Processor(VIDEO_QUEUE)` que delega
  ao pipeline e, em falha, chama `markFailed` e repropaga (retry do BullMQ).
- `VideosService`: `markReady`, `markFailed`, `getByIdOrThrow`.
- `src/worker/worker.module.ts` + `src/worker/main.ts` — contexto Nest sem HTTP;
  scripts `start:worker` / `start:worker:dev`.

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `src/videos/processing/video.processor.spec.ts` | Unit | Delegação no sucesso; `markFailed`+rethrow na falha |
| `src/videos/processing/video-processing.service.integration-spec.ts` | Integration | ffmpeg real: duração + metadados + thumbnail JPEG, status `ready` |

**Dependencies:** SI-03.2, SI-03.4

**Acceptance criteria:**

- Um vídeo real processado fica `ready` com `duration_seconds`, `metadata` e
  `thumbnail_key`; o thumbnail existe no storage e é JPEG.
- Falha no processamento marca `error` com `error_reason`.
- O worker roda como contêiner separado e consome a fila.

---

### SI-03.7 — Estabilização do Quality Gate

**Description:** Tornar a suíte determinística e verde para a Definition of Done.

**Technical actions:**

- Rodar a suíte em série (`--runInBand`) e com `--forceExit` (os clientes de
  integração — Redis/S3 — mantêm sockets abertos).
- `migrations.integration-spec.ts`: isolar o cenário de migração do schema
  construído por `synchronize` (dropar a tabela `videos` e os enums antes de
  reaplicar as migrations, sem corrida com os drops paralelos).
- `eslint.config.mjs`: alinhar as regras `no-unsafe-*` e `require-await` à política
  documentada (warnings) e desligar `unbound-method`/`no-unsafe-function-type` só em
  arquivos de teste.
- Testes de integração que enfileiram usam uma fila própria (`-itest`) para não
  disputar com o worker em execução.

**Tests:** a própria suíte (`npm test`, `npm run test:e2e`) verde e estável.

**Dependencies:** SI-03.4, SI-03.6

**Acceptance criteria:** `npm test`, `npm run test:e2e`, `npx tsc --noEmit` e
`npm run lint` passam de forma determinística com o stack completo no Compose.

---

## Technical Specifications

### Data Model

#### Video (`videos`)

| Coluna | Tipo | Notas |
|--------|------|-------|
| `id` | uuid PK | `uuid_generate_v4()` |
| `public_id` | varchar(16) | **UNIQUE** — handle curto da URL (base62, 11 chars) |
| `channel_id` | uuid FK → `channels.id` | indexado |
| `title` | varchar(120) | |
| `status` | enum `videos_status_enum` | `draft`\|`processing`\|`ready`\|`error`, default `draft` |
| `storage_key` | varchar(512) | chave do objeto de origem |
| `thumbnail_key` | varchar(512) null | chave do thumbnail (após processar) |
| `upload_id` | varchar(512) null | id do multipart em andamento; limpo no complete |
| `content_type` | varchar(255) null | ex.: `video/mp4` |
| `size_bytes` | bigint null | transformer bigint→number |
| `duration_seconds` | double precision null | do ffprobe |
| `metadata` | jsonb null | saída do ffprobe |
| `error_reason` | text null | motivo quando `error` |
| `created_at` / `updated_at` | timestamp | Create/Update date columns |

### API Contracts

| Método | Rota | Auth | Request | Sucesso |
|--------|------|------|---------|---------|
| POST | `/videos` | Bearer | `{ title, contentType, sizeBytes }` | `201` `{ videoId, publicId, uploadId, storageKey, partSize, parts[], status }` |
| POST | `/videos/:id/complete` | Bearer | `{ parts: [{ partNumber, etag }] }` | `200` `VideoResponse` (status `processing`) |
| GET | `/videos` | Bearer | — | `200` `VideoResponse[]` do canal |
| GET | `/videos/:publicId` | Público | — | `200` `VideoResponse` |
| GET | `/videos/:publicId/stream` | Público | header `Range` opcional | `200` (completo) / `206` (parcial) stream |
| GET | `/videos/:publicId/download` | Público | — | `302` → URL pré-assinada |
| GET | `/videos/:publicId/thumbnail` | Público | — | `200` imagem JPEG |

`VideoResponse`: `{ id, publicId, channelId, title, status, durationSeconds, sizeBytes, contentType, streamUrl, downloadUrl, thumbnailUrl, createdAt, updatedAt }`.

### Authorization Matrix

| Operação | Anônimo | Usuário autenticado (dono do canal) |
|----------|---------|--------------------------------------|
| Iniciar/concluir upload | ✗ (401) | ✓ (no próprio canal) |
| Listar vídeos do canal | ✗ (401) | ✓ |
| Metadados / stream / download / thumbnail | ✓ | ✓ |
| Concluir/alterar vídeo de outro canal | — | ✗ (404) |

### Error Catalog

| Código | HTTP | Quando |
|--------|------|--------|
| `VIDEO_NOT_FOUND` | 404 | `publicId`/`id` inexistente ou de outro canal |
| `CHANNEL_NOT_FOUND` | 404 | usuário sem canal |
| `UPLOAD_NOT_PENDING` | 409 | `complete` em vídeo que não está `draft` |
| `VIDEO_NOT_READY` | 409 | stream/download de vídeo não `ready` |
| (ValidationPipe) | 400 | DTO inválido (título vazio, contentType não-`video/*`, `sizeBytes` fora de 1..10GB) |
| (JwtAuthGuard) | 401 | rota protegida sem/with token inválido |
| `416` | 416 | `Range` presente e insatisfazível |

### Events / Messages

| Fila | Job | Payload | Retry | Produtor | Consumidor |
|------|-----|---------|-------|----------|------------|
| `video-processing` (Redis/BullMQ) | `process-video` | `{ videoId: string }` | `attempts: 3`, backoff exponencial (2s) | API (`VideosService.completeUpload`) | `VideoProcessor` (worker) |

Fluxo do job: `getByIdOrThrow` → `downloadToFile` (fonte) → `ffprobe` (duração/metadados)
→ `ffmpeg` (thumbnail) → `putObject` (thumbnail) → `markReady`. Em exceção:
`markFailed` + rethrow (BullMQ re-tenta; esgotado, fica `error`).

### Dependency Map

```
SI-03.1 (infra/config/deps)
   ├─ SI-03.2 (StorageService)
   └─ SI-03.3 (QueueModule)
          └─ SI-03.4 (entity, migration, upload)  ← SI-03.2, SI-03.3
                 ├─ SI-03.5 (playback público)     ← SI-03.4
                 └─ SI-03.6 (processing + worker)  ← SI-03.2, SI-03.4
                        └─ SI-03.7 (quality gate)  ← SI-03.4, SI-03.6
```

### Deliverables

- Tabela `videos` + migration `CreateVideos`.
- Módulo de vídeos (upload multipart pré-assinado, conclusão, listagem, metadados,
  streaming por range, download, thumbnail).
- `StorageService` (S3), `QueueModule` (BullMQ), pipeline de processamento
  (`FfmpegService`, `VideoProcessingService`), `VideoProcessor` e worker
  (`WorkerModule` + entrypoint).
- Infra no Compose: `redis`, `storage` (SeaweedFS), `video-worker`; `ffmpeg` na
  imagem.
- Suíte unit + integração + e2e verde; `tsc` código 0; lint verde.
- `CLAUDE.md` atualizado com a seção de vídeos.
