---
kind: phase
name: phase-03-videos
sources_mtime:
  docs/project-plan.md: "2026-04-08T14:58:57-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-27T00:00:00-03:00"
  docs/decisions/technical-decisions-phase-02-auth.md: "2026-05-12T12:23:19-03:00"
  docs/phases/phase-02-auth/phase-02-auth.md: "2026-05-12T13:36:17-03:00"
---

# phase-03-videos — Context

## Scope

Entregar o módulo de vídeos do StreamTube no backend (`nestjs-project/`), dando
continuidade às Fases 01 e 02. A fase cobre o ciclo de upload de arquivos
grandes (até 10GB) sem travar a API, o processamento assíncrono do vídeo
(metadados + thumbnail) por um worker dedicado, o armazenamento de objetos
S3-compatível, o streaming por range, o download e a URL única por vídeo.

Em escopo: tabela `videos` ligada ao canal; endpoints de upload/conclusão,
listagem, metadados públicos, streaming, download e thumbnail; infraestrutura
nova no Compose (object storage, fila Redis, worker); migration; testes nos três
níveis; Definition of Done completa.

Fora de escopo: edição/publicação de vídeos (Fase 04), página de player (Fase
05), interações sociais (Fase 06), home/busca (Fase 07) e todo o `next-frontend/`.

## Decisions Index

| ID | Decisão | Capability |
|----|---------|------------|
| TD-01 | Fila BullMQ + Redis | Processamento em segundo plano |
| TD-02 | Upload multipart pré-assinado direto ao storage | Upload de até 10GB sem travar |
| TD-03 | AWS SDK v3 + SeaweedFS (S3 local; MinIO em produção) | Armazenamento de arquivos |
| TD-04 | ffprobe/ffmpeg via child_process | Metadados + thumbnail |
| TD-05 | Worker em contêiner separado | Processamento em segundo plano |
| TD-06 | Streaming por range (206); download por redirect pré-assinado | Streaming + download |
| TD-07 | `public_id` curto base62 único | URL única por vídeo |
| TD-08 | Ciclo draft → processing → ready/error | Pré-cadastro + processamento |

## Capability Coverage

| Capability (project-plan, Fase 03) | Decisões | SIs |
|---|---|---|
| Serviço de armazenamento (vídeos e thumbnails) | TD-03 | SI-03.2 |
| Serviço de processamento em segundo plano (filas) | TD-01, TD-05 | SI-03.3, SI-03.6 |
| Upload de até 10GB sem impacto | TD-02 | SI-03.4 |
| Pré-cadastro automático como rascunho | TD-08 | SI-03.4 |
| Processamento automático (duração/metadados) | TD-04 | SI-03.6 |
| Geração automática de thumbnail | TD-04 | SI-03.6 |
| URL única por vídeo | TD-07 | SI-03.1, SI-03.4 |
| Reprodução via streaming | TD-06 | SI-03.5 |
| Download do vídeo | TD-06 | SI-03.5 |

## Decisions Detail

### phase-03-videos/TD-01
Fila `video-processing` em BullMQ sobre Redis; job `process-video`; `attempts: 3`
com backoff exponencial. Peer `ioredis`. Produtor na API, consumidor no worker.

### phase-03-videos/TD-02
`POST /videos` cria o rascunho e o multipart upload, devolvendo URLs pré-assinadas
por parte (tamanho por `UPLOAD_PART_SIZE_MB`). O cliente envia as partes direto ao
storage; `POST /videos/:id/complete` conclui o multipart. O arquivo nunca passa
pela API.

### phase-03-videos/TD-03
`StorageService` encapsula o `S3Client` (AWS SDK v3) com `requestChecksumCalculation:
WHEN_REQUIRED` (compatibilidade de presigned com gateways S3). Servidor local:
SeaweedFS (`storage`, porta 8333); produção: S3/MinIO trocando endpoint/credenciais.
Bucket garantido na subida (idempotente, com retry).

### phase-03-videos/TD-04
`FfmpegService` chama `ffprobe` (duração + metadados) e `ffmpeg` (um frame →
thumbnail JPEG), via `execFile` (sem shell). Binários presentes na imagem.

### phase-03-videos/TD-05
`WorkerModule` + `src/worker/main.ts` sobem um contexto Nest sem HTTP; o
`@Processor` existe só aqui. Serviço `video-worker` no Compose.

### phase-03-videos/TD-06
`GET /videos/:publicId/stream` interpreta `Range` e devolve `206`/`200` fazendo
pipe do stream do storage. `GET /videos/:publicId/download` redireciona (302) para
uma URL pré-assinada com `Content-Disposition: attachment`.

### phase-03-videos/TD-07
`public_id` base62 de 11 chars (`crypto`), coluna `UNIQUE`; o serviço re-tenta na
colisão. Desacoplado do PK e da chave de storage.

### phase-03-videos/TD-08
Enum `draft → processing → ready | error`. Rascunho no início do upload;
`processing` ao concluir; `ready` após o worker; `error` em falha (com
`error_reason`) após esgotar as tentativas. Streaming/download exigem `ready`.

## Inherited Decisions Detail

Da Fase 02 (ver `docs/decisions/technical-decisions-phase-02-auth.md`):

- **Guard JWT global** (`@Public()` libera rotas anônimas) — usado: upload/listagem
  exigem auth; metadados/stream/download/thumbnail são públicos (acesso anônimo à
  visualização, item do project-plan).
- **Filtro de exceção de domínio** — reusado: as exceções de vídeo estendem
  `DomainException` e caem no mesmo envelope de erro.
- **ValidationPipe global** (`whitelist`, `forbidNonWhitelisted`, `transform`) —
  aplicado aos DTOs de upload/conclusão.
- **Canal 1:1 com usuário** — o vídeo pertence ao canal do usuário; resolvido via
  `channel.user_id = payload.sub`.

## Inherited Conventions

- Módulo por feature; controllers finos; serviços com regra de negócio
  (`.claude/rules/nestjs-*`).
- Repository pattern via `@InjectRepository`; migrations versionadas; sem `synchronize`
  em runtime.
- Docker: host dos serviços é o nome do serviço no Compose (`db`, `redis`, `storage`),
  nunca `localhost`.
- Commits em `feature/*` a partir de `dev`.

## Testing Requirements

- **Unit** (`*.spec.ts`): utilitários (range, public-id), lógica do serviço (mocks),
  processor (sucesso/falha).
- **Integração** (`*.integration-spec.ts`): entidade/tabela; StorageService contra o
  storage real (multipart presigned, range, download); serviço contra DB+storage+fila
  reais; processamento contra ffmpeg real.
- **E2E** (`*.e2e-spec.ts`): ciclo de upload via HTTP, metadados, streaming 200/206,
  download 302, erros 401/400/409.
- A suíte de integração compartilha um banco e roda em série (`--runInBand`), com os
  testes que enfileiram usando uma fila própria para não disputar com o worker.
