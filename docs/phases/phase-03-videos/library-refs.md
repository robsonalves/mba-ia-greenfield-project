---
libs:
  "@nestjs/bullmq":
    version: "12.1.0"
    context7_id: null
    fetched_at: "2026-12-27T00:00:00-03:00"
  bullmq:
    version: "6.9.3"
    context7_id: null
    fetched_at: "2026-12-27T00:00:00-03:00"
  ioredis:
    version: "5.11.1"
    context7_id: null
    fetched_at: "2026-12-27T00:00:00-03:00"
  "@aws-sdk/client-s3":
    version: "3.1197.0"
    context7_id: null
    fetched_at: "2026-12-27T00:00:00-03:00"
  "@aws-sdk/s3-request-presigner":
    version: "3.1197.0"
    context7_id: null
    fetched_at: "2026-12-27T00:00:00-03:00"
sources_mtime:
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-27T00:00:00-03:00"
---

# phase-03-videos — Library References

Bibliotecas fixadas para esta fase. As versões abaixo são as **efetivamente
instaladas** no projeto (confirmadas em `node_modules`), e os trechos de API
refletem o que o código usa. _Nota: o MCP Context7 não estava disponível nesta
sessão; as versões foram fixadas pela instalação real e as notas vêm da
documentação oficial das libs._

## @nestjs/bullmq (12.1.0) + bullmq (6.9.3)

Fila de processamento (TD-01). Pacote ESM puro — o Jest precisa transpilar
`@nestjs/bullmq`/`@nestjs/bull-shared` (`transformIgnorePatterns`).

- **Conexão compartilhada:** `BullModule.forRootAsync({ useFactory: () => ({ connection: { host, port }, defaultJobOptions: { attempts, backoff } }) })` — em `QueueModule`.
- **Registrar a fila:** `BullModule.registerQueue({ name: 'video-processing' })` (produtor e consumidor).
- **Produzir:** injetar `@InjectQueue('video-processing') queue: Queue` e `queue.add('process-video', { videoId })`.
- **Consumir:** `@Processor('video-processing', { concurrency }) class VideoProcessor extends WorkerHost { async process(job: Job) {} }` — o worker inicia ao bootstrap do módulo.
- **Peer obrigatório:** `ioredis` (o BullMQ carrega o cliente Redis dele).

## ioredis (5.11.1)

Cliente Redis usado pelo BullMQ (peer dependency). Não é importado diretamente
pelo código da aplicação; sua presença é obrigatória para o BullMQ instanciar a
conexão.

## @aws-sdk/client-s3 (3.1197.0) + @aws-sdk/s3-request-presigner (3.1197.0)

Cliente S3 e presigner (TD-02, TD-03). Comandos usados em `StorageService`:

- **Cliente:** `new S3Client({ endpoint, region, credentials, forcePathStyle: true, requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED' })`.
  - O `WHEN_REQUIRED` é necessário: o default (`WHEN_SUPPORTED`) injeta um checksum CRC32 na URL pré-assinada que gateways S3-compatíveis (MinIO/SeaweedFS) rejeitam.
- **Multipart:** `CreateMultipartUploadCommand` → `UploadPartCommand` (pré-assinado via `getSignedUrl`) → `CompleteMultipartUploadCommand` (ordenando as partes por `PartNumber` + `ETag`); `AbortMultipartUploadCommand` para cancelar.
- **Leitura com range:** `GetObjectCommand({ Range: 'bytes=start-end' })` → `res.Body` é um `Readable`; `res.ContentRange` carrega `bytes start-end/total`.
- **Download pré-assinado:** `getSignedUrl(client, new GetObjectCommand({ ResponseContentDisposition: 'attachment; filename="..."' }), { expiresIn })`.
- **Bucket:** `HeadBucketCommand` / `CreateBucketCommand` (ensureBucket idempotente, com retry).
- **Escrita (worker):** `PutObjectCommand` (thumbnail); `GetObjectCommand` + pipe para arquivo (download da fonte sem bufferizar).

## ffmpeg / ffprobe (binários do sistema)

Não são pacotes npm — instalados na imagem (`Dockerfile.dev`, `apt install ffmpeg`)
e chamados via `child_process.execFile` (TD-04):

- **Metadados:** `ffprobe -v quiet -print_format json -show_format -show_streams <arquivo>` → `format.duration` + streams.
- **Thumbnail:** `ffmpeg -y -ss <t> -i <arquivo> -frames:v 1 -vf scale=640:-1 -f image2 <saida.jpg>`.
