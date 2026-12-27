# phase-03-videos — Progress

**Status:** completed
**SIs:** 7/7 completed
**Suite:** `npm test` 179/179 · `npm run test:e2e` 59/59 · `npx tsc --noEmit` exit 0 · `npm run lint` exit 0

### SI-03.1 — Dependências, Config Namespaces e Infra no Compose
- **Status:** completed
- **Tests:** env.validation.integration-spec.ts verde (chaves S3 obrigatórias + defaults)
- **Observations:** As imagens do MinIO não são publicamente puxáveis neste ambiente (`pull access denied` no Docker Hub e no quay.io); adotado SeaweedFS como gateway S3 real (ver TD-03). `ffmpeg` adicionado ao `Dockerfile.dev`. `bullmq` v6 exige o peer `ioredis` (adicionado).

### SI-03.2 — StorageService (cliente S3)
- **Status:** completed
- **Tests:** 4/4 (storage.service.integration-spec.ts) — multipart presigned, range, download, put/head
- **Observations:** O AWS SDK v3 injeta checksum CRC32 por padrão, que quebra o `PUT` pré-assinado em gateways S3-compatíveis (400); resolvido com `requestChecksumCalculation: WHEN_REQUIRED`.

### SI-03.3 — QueueModule (BullMQ)
- **Status:** completed
- **Tests:** coberto por SI-03.4/SI-03.6
- **Observations:** `@nestjs/bullmq` é ESM puro — o Jest precisou de `transformIgnorePatterns` para transpilar `@nestjs/bullmq` e `@nestjs/bull-shared`.

### SI-03.4 — Entidade Video, Migration e Endpoints de Upload
- **Status:** completed
- **Tests:** 24/24 (public-id.util.spec, videos.service.spec, video.entity.integration-spec, videos.service.integration-spec)
- **Observations:** O `public_id` é reivindicado por INSERT (com retry na colisão) antes de criar o multipart, para não deixar uploads órfãos. `size_bytes` (bigint) usa transformer para `number`.

### SI-03.5 — Endpoints Públicos de Reprodução
- **Status:** completed
- **Tests:** range.util.spec (8) + cobertura e2e (streaming 200/206, download 302, 409)
- **Observations:** Streaming usa `@Res()` com pipe do stream do storage (sem bufferizar); download é redirect 302 pré-assinado.

### SI-03.6 — Pipeline de Processamento e Worker
- **Status:** completed
- **Tests:** video.processor.spec (2) + video-processing.service.integration-spec (ffmpeg real)
- **Observations:** O worker roda como contêiner separado (`WorkerModule` + `src/worker/main.ts`, `createApplicationContext`). O `WorkerModule` registra `User` no `forFeature` porque `Channel` referencia `User` (metadados do TypeORM).

### SI-03.7 — Estabilização do Quality Gate
- **Status:** completed
- **Tests:** suíte completa verde e determinística (5 execuções consecutivas 179/179)
- **Observations:** A flakiness pré-existente vinha da corrida entre specs `synchronize` e o `migrations.integration-spec` num banco compartilhado; resolvida rodando em série (`--runInBand`), isolando o drop da tabela `videos`/enums no spec de migrations (sem corrida com os drops paralelos) e usando uma fila própria (`-itest`) nos testes que enfileiram para não disputar com o worker. `--forceExit` fecha a suíte apesar dos sockets abertos de Redis/S3.
