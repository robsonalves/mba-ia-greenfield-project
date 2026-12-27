---
scope_type: phase
related_phases: [3]
status: decided
date: 2026-12-27
scope_description: "Upload de vídeos de até 10GB sem travar a API, processamento assíncrono (metadados + thumbnail) por um worker, armazenamento de objetos S3-compatível, streaming por range e URL única por vídeo."
---

# Technical Decisions — Phase 03: Upload e Processamento de Vídeos

_Subprojeto em escopo:_

- `nestjs-project/` — backend que entrega o módulo de vídeos (upload, conclusão, listagem, metadados, streaming, download), a infraestrutura nova (object storage, fila e worker) e a migration da tabela de vídeos. O `next-frontend/` está fora do escopo desta fase.

A decisão de stack genuinamente em aberto no `docs/project-plan.md` é a **fila** (marcada como TBD). O object storage já é dado (S3-compatível). As demais decisões abaixo derivam dos requisitos da fase.

---

## TD-01: Tecnologia de Fila de Processamento

**Escopo:** Backend

**Capability:** Serviço de processamento em segundo plano (filas)

**Contexto:** O processamento de vídeo (extração de metadados e geração de thumbnail) é pesado e não pode bloquear a resposta ao usuário. É preciso uma fila durável, com retry, consumida por um worker em processo/contêiner separado. O projeto deixou a tecnologia explicitamente em aberto.

**Opções:**

### Opção A: BullMQ + Redis (`@nestjs/bullmq`)
- Fila baseada em Redis, padrão de fato no ecossistema NestJS. Integração oficial (`@nestjs/bullmq`) com `@Processor`/`WorkerHost`.
- **Prós:** retries com backoff exponencial, concorrência configurável, jobs atrasados, worker como processo separado trivial, observabilidade madura. Integra limpo com DI do Nest.
- **Contras:** adiciona o Redis como dependência de infraestrutura.

### Opção B: pg-boss (fila sobre PostgreSQL)
- Fila usando o Postgres já existente — nenhuma infra nova.
- **Prós:** zero infra adicional; transações junto com os dados.
- **Contras:** menos adequado para throughput alto; concorrer fila e carga transacional no mesmo banco; integração NestJS menos estabelecida.

### Opção C: RabbitMQ / SQS
- Broker dedicado (AMQP) ou fila gerenciada.
- **Prós:** robusto, roteamento avançado.
- **Contras:** mais peso operacional que o necessário aqui; SQS acopla à AWS no ambiente local.

**Recomendação:** **BullMQ + Redis.** É a escolha idiomática para NestJS, entrega retry/backoff e worker separado com pouco código, e o custo do Redis é baixo e padrão. O ganho de "zero infra" do pg-boss não compensa misturar fila e carga transacional no mesmo Postgres.

**Decisão:** A (BullMQ + Redis). Fila `video-processing`; job `process-video`; `attempts: 3`, backoff exponencial. Requer o pacote peer `ioredis`.

---

## TD-02: Estratégia de Upload de até 10GB sem Travar a API

**Escopo:** Backend

**Capability:** Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance

**Contexto:** Passar um arquivo de 10GB pelo processo da API o derruba (memória/tempo). O arquivo não pode transitar pela API.

**Opções:**

### Opção A: Upload direto ao storage via URL pré-assinada **multipart**
- A API cria o multipart upload e devolve URLs pré-assinadas por parte; o cliente faz `PUT` de cada parte direto no storage; a API conclui o multipart.
- **Prós:** o arquivo nunca passa pela API; suporta >5GB (o `PUT` único do S3 limita em 5GB); permite retomar parte a parte; a API só assina e conclui.
- **Contras:** fluxo em três passos (iniciar → enviar partes → concluir); o cliente orquestra as partes.

### Opção B: URL pré-assinada de `PUT` único
- Uma URL pré-assinada para um `PUT` único.
- **Prós:** mais simples.
- **Contras:** o `PUT` único do S3 limita em 5GB — não cobre os 10GB exigidos.

### Opção C: Proxy pela API (streaming de upload)
- A API recebe o arquivo e repassa ao storage.
- **Contras:** o arquivo transita pela API; é exatamente o que o enunciado proíbe (reprova automática).

**Recomendação:** **Opção A (multipart pré-assinado).** É a única que honra "até 10GB sem travar" com o arquivo fora da API. O tamanho da parte é configurável (`UPLOAD_PART_SIZE_MB`, padrão 64MB); o número de partes é derivado do `sizeBytes` informado.

**Decisão:** A. Endpoints: `POST /videos` (inicia, pré-cadastra o rascunho e devolve as partes pré-assinadas) e `POST /videos/:id/complete` (conclui o multipart e enfileira o processamento).

---

## TD-03: Cliente de Object Storage e Servidor S3 Local

**Escopo:** Backend / Infraestrutura

**Capability:** Serviço de armazenamento de arquivos (vídeos e thumbnails)

**Contexto:** O storage é dado como S3-compatível (o projeto aponta para S3, rodando MinIO localmente). A aplicação deve falar S3 por uma biblioteca estável e trocar para S3 em produção sem mudar código.

**Opções (cliente):** AWS SDK v3 (`@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner`) — SDK oficial, modular, com presigner. **Decidido.**

**Opções (servidor S3 local):**

### Opção A: MinIO
- Escolha de referência do projeto. S3-compatível, popular.
- **Contras observados:** as imagens do MinIO (`minio/minio`, `minio/mc`) deixaram de ser publicamente puxáveis do Docker Hub e do quay.io neste ambiente (`pull access denied`), inviabilizando subir MinIO no Compose aqui.

### Opção B: SeaweedFS (`chrislusf/seaweedfs`), gateway S3
- Storage real, self-hostable, com gateway S3 (porta 8333), multipart e URLs pré-assinadas. Imagem pública e puxável.
- **Prós:** storage **real** (não um mock), S3-compatível, roda tudo-em-um no Compose; a aplicação usa o mesmo AWS SDK sem mudança.
- **Contras:** exige configurar uma identidade S3 (accessKey/secretKey) para validar as requisições assinadas.

### Opção C: adobe/s3mock
- Mock S3 em memória, feito para testes.
- **Contras:** é um "mock", não storage real — enfraquece o requisito de storage real no Compose.

**Recomendação:** cliente **AWS SDK v3**; servidor local **SeaweedFS**. O MinIO é a referência, mas suas imagens não são puxáveis aqui; o SeaweedFS é igualmente S3-compatível e **real**, e prova o ponto arquitetural (a aplicação é agnóstica ao provedor). Em produção, basta trocar `S3_ENDPOINT`/credenciais para a AWS S3 ou MinIO.

**Nota de compatibilidade:** o AWS SDK v3 passou a injetar checksums CRC32 por padrão, que ele embute na URL pré-assinada como um header placeholder que gateways S3-compatíveis (MinIO/SeaweedFS) rejeitam. Resolvido com `requestChecksumCalculation: 'WHEN_REQUIRED'` e `responseChecksumValidation: 'WHEN_REQUIRED'` no `S3Client`.

**Decisão:** AWS SDK v3 + SeaweedFS no Compose (serviço `storage`), bucket `streamtube-videos` garantido na subida da aplicação (idempotente, com retry).

---

## TD-04: Extração de Metadados e Geração de Thumbnail

**Escopo:** Backend (worker)

**Capability:** Processamento automático do vídeo (duração/metadados) e geração de thumbnail

**Opções:**

### Opção A: `ffprobe`/`ffmpeg` direto via `child_process` (`execFile`)
- Chamar os binários diretamente, sem shell.
- **Prós:** sem dependência npm extra; controle total dos argumentos; `execFile` evita injeção de shell; os binários já estão na imagem do worker.
- **Contras:** parsing manual da saída JSON do ffprobe.

### Opção B: `fluent-ffmpeg`
- Wrapper em JS sobre o ffmpeg.
- **Prós:** API fluente.
- **Contras:** dependência a mais, manutenção irregular; ainda exige o ffmpeg no sistema.

**Recomendação:** **Opção A.** O ganho do wrapper é pequeno e troca uma dependência por um parsing trivial. `ffprobe -show_format -show_streams` dá duração + metadados; `ffmpeg -ss T -frames:v 1` extrai o frame do thumbnail.

**Decisão:** A. `FfmpegService` isolado (testável contra arquivos reais), invocado pelo `VideoProcessingService`.

---

## TD-05: Onde o Worker Roda

**Escopo:** Backend / Infraestrutura

**Capability:** Serviço de processamento em segundo plano (worker)

**Opções:**

### Opção A: Contêiner `video-worker` separado (entrypoint próprio)
- Um `WorkerModule` com um bootstrap `createApplicationContext` (sem HTTP); o `@Processor` só é registrado aqui. A API registra apenas o produtor (`registerQueue`), nunca o consumidor.
- **Prós:** separação real produtor/consumidor; o worker escala independente da API; a API não gasta CPU com ffmpeg.
- **Contras:** um serviço a mais no Compose; o worker precisa do ffmpeg na imagem.

### Opção B: Processor dentro do processo da API
- **Contras:** processar vídeo no mesmo processo que serve HTTP compete por CPU e contraria "em segundo plano, sem bloquear".

**Recomendação:** **Opção A.** É o modelo que o diagrama de arquitetura do projeto já prevê (Video Worker como contêiner separado).

**Decisão:** A. Serviço `video-worker` no Compose, mesma imagem (com ffmpeg), rodando `start:worker:dev`.

---

## TD-06: Entrega de Streaming e Download

**Escopo:** Backend

**Capability:** Reprodução via streaming (sem download completo) e download do vídeo

**Opções:**

### Streaming
- **A: Proxy com Range na API** — a API encaminha o header `Range` ao storage e devolve `206 Partial Content` com `Content-Range`, fazendo pipe do stream (sem bufferizar o arquivo inteiro).
- **B: Redirect para GET pré-assinado** — 302 para uma URL do storage.

**Decisão (streaming):** **A.** O proxy com Range é self-contido, controla o contrato HTTP (206, `Accept-Ranges`, `Content-Range`) e faz pipe por stream — não carrega o arquivo em memória. Atende "começar a tocar sem baixar tudo".

### Download
- **Decisão (download):** **redirect 302 para URL pré-assinada** com `Content-Disposition: attachment`, para o download pesado sair direto do storage, sem passar pela API.

---

## TD-07: URL Única por Vídeo

**Escopo:** Backend

**Capability:** URL única por vídeo, sem conflito

**Opções:** sequência no banco (previsível/enumerável), UUID (longo), ou **id curto base62 aleatório** (`public_id`, 11 chars via `crypto`).

**Recomendação:** **id curto base62** — curto para a URL, não enumerável, ~65 bits de entropia. A constraint `UNIQUE` no banco é a fonte de verdade; o serviço re-tenta na colisão (praticamente nunca). O `public_id` é desacoplado do PK (uuid) e da chave de storage.

**Decisão:** `public_id` base62 de 11 chars, `UNIQUE`, usado nas rotas `GET /videos/:publicId[...]`.

---

## TD-08: Ciclo de Status e Tratamento de Falha

**Escopo:** Backend

**Capability:** Pré-cadastro como rascunho + processamento automático

**Contexto:** O vídeo precisa refletir seu estágio e o que acontece se o processamento falhar.

**Decisão:** enum `draft → processing → ready | error`.
- `draft`: pré-cadastrado ao **iniciar** o upload (antes de enviar os bytes).
- `processing`: após `complete`, quando o job é enfileirado.
- `ready`: worker extraiu metadados + gerou thumbnail.
- `error`: o worker captura a exceção, grava `error_reason` e repropaga — o BullMQ re-tenta (3x); esgotado, o vídeo fica `error`. Resposta pessoal: streaming/download só são permitidos em `ready` (senão `409`).

---

## Riscos residuais (aceitos)

- **Orquestração das partes no cliente.** O multipart pré-assinado transfere ao cliente a responsabilidade de enviar as partes e coletar os ETags. É o custo inerente de manter o arquivo fora da API.
- **Thumbnail de um único frame.** Pega um frame próximo ao início/meio; vídeos atípicos podem gerar um frame pouco representativo. Fora de escopo refinar a heurística.
- **SeaweedFS no lugar do MinIO.** Substituição forçada pela indisponibilidade das imagens do MinIO; o código é idêntico (AWS SDK). Em produção usa-se S3/MinIO trocando só o endpoint/credenciais.
- **Reprocessamento manual.** Um vídeo em `error` não é reprocessado automaticamente; exigiria um endpoint de retry (fora de escopo da fase).
