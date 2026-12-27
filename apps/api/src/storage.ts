import {
  CreateBucketCommand,
  GetObjectCommand,
  NoSuchKey,
  PutBucketPolicyCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { artifactHashOf, type Hex32, type UploadTicket } from "@payonpass/shared";

const UPLOAD_SECONDS = 600;

export interface StorageOptions {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
}

/**
 * Files by their SHA-256, in S3 compatible storage. Verifiers read the bucket directly, so they do not need
 * the API to do their work.
 */
export class Storage {
  readonly #s3: S3Client;
  readonly #bucket: string;

  constructor(options: StorageOptions) {
    this.#bucket = options.bucket;
    this.#s3 = new S3Client({
      endpoint: options.endpoint,
      region: options.region,
      forcePathStyle: true,
      credentials: {
        accessKeyId: options.accessKeyId,
        secretAccessKey: options.secretAccessKey,
      },
      // Otherwise the SDK signs a CRC32 of the empty body into upload links.
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED",
    });
  }

  /** For the local chain. Reading is public, because everything in here is public on-chain anyway. */
  async createPublicBucket(): Promise<void> {
    await this.#s3.send(new CreateBucketCommand({ Bucket: this.#bucket })).catch((error: Error) => {
      if (error.name !== "BucketAlreadyOwnedByYou") throw error;
    });
    const resource = `arn:aws:s3:::${this.#bucket}`;
    const Policy = JSON.stringify({
      Version: "2012-10-17",
      Statement: [
        { Effect: "Allow", Principal: "*", Action: "s3:GetObject", Resource: `${resource}/*` },
        // Lets S3 answer "not found" instead of "forbidden". A verifier has to know the difference.
        { Effect: "Allow", Principal: "*", Action: "s3:ListBucket", Resource: resource },
      ],
    });
    await this.#s3.send(new PutBucketPolicyCommand({ Bucket: this.#bucket, Policy }));
  }

  async putArtifact(bytes: Uint8Array): Promise<Hex32> {
    const hash = artifactHashOf(bytes);
    await this.#put(artifactKey(hash), bytes, "application/octet-stream");
    return hash;
  }

  async putSpec(specHash: Hex32, json: string): Promise<void> {
    await this.#put(`specs/${specHash.slice(2)}`, Buffer.from(json, "utf8"), "application/json");
  }

  /** `null` when the file does not exist. Throws when its content does not match its name. */
  async getArtifact(hash: Hex32): Promise<Uint8Array | null> {
    try {
      const object = await this.#s3.send(
        new GetObjectCommand({ Bucket: this.#bucket, Key: artifactKey(hash) }),
      );
      const bytes = await object.Body?.transformToByteArray();
      if (!bytes || artifactHashOf(bytes) !== hash) {
        throw new Error(`the stored file ${hash} does not match its hash`);
      }
      return bytes;
    } catch (error) {
      if (error instanceof NoSuchKey) return null;
      throw error;
    }
  }

  /** A link that accepts exactly these bytes. The storage compares the checksum itself. */
  async uploadTicket(hash: Hex32, size: number): Promise<UploadTicket> {
    const checksum = Buffer.from(hash.slice(2), "hex").toString("base64");
    const url = await getSignedUrl(
      this.#s3,
      new PutObjectCommand({
        Bucket: this.#bucket,
        Key: artifactKey(hash),
        ContentLength: size,
        ChecksumSHA256: checksum,
      }),
      {
        expiresIn: UPLOAD_SECONDS,
        unhoistableHeaders: new Set(["x-amz-checksum-sha256"]),
        signableHeaders: new Set(["content-length"]),
      },
    );
    return { needed: true, url, headers: { "x-amz-checksum-sha256": checksum } };
  }

  async #put(key: string, body: Uint8Array, type: string): Promise<void> {
    await this.#s3.send(
      new PutObjectCommand({ Bucket: this.#bucket, Key: key, Body: body, ContentType: type }),
    );
  }
}

const artifactKey = (hash: Hex32) => `artifacts/${hash.slice(2)}`;
