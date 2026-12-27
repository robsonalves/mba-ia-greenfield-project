import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { Channel } from '../../channels/entities/channel.entity';

export enum VideoStatus {
  Draft = 'draft',
  Processing = 'processing',
  Ready = 'ready',
  Error = 'error',
}

// bigint columns come back from pg as strings; keep the domain in `number`
// (a 10GB file is ~10^10 bytes, well within Number.MAX_SAFE_INTEGER).
const bigintToNumber = {
  to: (value?: number | null): number | null | undefined => value,
  from: (value?: string | null): number | null =>
    value === null || value === undefined ? null : Number(value),
};

@Entity('videos')
export class Video {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  // Short, collision-resistant public handle used in the watch/stream/download
  // URLs. Never the primary key, so storage layout and routing stay decoupled.
  // The UNIQUE constraint provides the lookup index.
  @Column({ type: 'varchar', length: 16, unique: true })
  public_id: string;

  @Index()
  @Column({ type: 'uuid' })
  channel_id: string;

  @Column({ type: 'varchar', length: 120 })
  title: string;

  @Column({ type: 'enum', enum: VideoStatus, default: VideoStatus.Draft })
  status: VideoStatus;

  // Object-storage key of the uploaded source file.
  @Column({ type: 'varchar', length: 512 })
  storage_key: string;

  // Object-storage key of the generated thumbnail (null until processed).
  @Column({ type: 'varchar', length: 512, nullable: true })
  thumbnail_key: string | null;

  // Multipart upload id, held while the upload is in flight; cleared on complete.
  @Column({ type: 'varchar', length: 512, nullable: true })
  upload_id: string | null;

  @Column({ type: 'varchar', length: 255, nullable: true })
  content_type: string | null;

  @Column({ type: 'bigint', nullable: true, transformer: bigintToNumber })
  size_bytes: number | null;

  @Column({ type: 'double precision', nullable: true })
  duration_seconds: number | null;

  // Raw probe output (streams, codecs, format) for troubleshooting/analytics.
  @Column({ type: 'jsonb', nullable: true })
  metadata: Record<string, unknown> | null;

  @Column({ type: 'text', nullable: true })
  error_reason: string | null;

  @ManyToOne(() => Channel)
  @JoinColumn({ name: 'channel_id' })
  channel: Channel;

  @CreateDateColumn()
  created_at: Date;

  @UpdateDateColumn()
  updated_at: Date;
}
