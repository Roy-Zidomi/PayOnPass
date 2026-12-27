import { createHash, randomBytes } from "node:crypto";

import type { Address } from "@payonpass/shared";
import type { FastifyReply, FastifyRequest } from "fastify";
import { type Hex, verifyMessage } from "viem";
import { generateSiweNonce, parseSiweMessage, validateSiweMessage } from "viem/siwe";

import type { Context } from "./context.ts";
import { HttpError } from "./errors.ts";

const COOKIE = "payonpass_session";
const SESSION_SECONDS = 24 * 60 * 60;
const NONCE_MINUTES = 10;

const hashOf = (token: string) => createHash("sha256").update(token).digest("hex");

export async function createNonce({ sql }: Context): Promise<string> {
  await sql`delete from auth_nonces where expires_at < now()`;
  const nonce = generateSiweNonce();
  await sql`
    insert into auth_nonces (nonce, expires_at)
    values (${nonce}, now() + ${NONCE_MINUTES} * interval '1 minute')`;
  return nonce;
}

/** Checks a Sign-In with Ethereum message (EIP-4361) and opens a session (TGS-1). */
export async function signIn(
  context: Context,
  reply: FastifyReply,
  input: { message: string; signature: string },
): Promise<Address> {
  const { sql, deployment, webOrigin } = context;
  const refuse = (reason: string) => new HttpError(401, "sign_in_refused", reason);
  const message = parseSiweMessage(input.message);
  const { address, nonce, uri, chainId } = message;
  if (!address || !nonce) throw refuse("This is not a Sign-In with Ethereum message");

  // Deleting the nonce is what makes it work only once, also when two requests arrive together.
  const used = await sql`
    delete from auth_nonces where nonce = ${nonce} and expires_at > now() returning nonce`;
  if (used.length === 0) throw refuse("The nonce is unknown, expired or already used");

  const { host, protocol } = new URL(webOrigin);
  const valid = validateSiweMessage({ message, domain: host, nonce });
  if (!valid || !uri || originOf(uri) !== `${protocol}//${host}`) {
    throw refuse("The message is for another website or no longer valid");
  }
  if (chainId !== deployment.chainId) throw refuse("The message is for another chain");
  const signed = await verifyMessage({
    address,
    message: input.message,
    signature: input.signature as Hex,
  }).catch(() => false);
  if (!signed) throw refuse("The signature does not belong to this address");

  const token = randomBytes(32).toString("base64url");
  const wallet = address.toLowerCase() as Address;
  await sql`
    insert into sessions (token_hash, wallet, expires_at)
    values (${hashOf(token)}, ${wallet}, now() + ${SESSION_SECONDS} * interval '1 second')`;
  setCookie(context, reply, token, SESSION_SECONDS);
  return wallet;
}

export async function signOut(
  context: Context,
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  const token = tokenOf(request);
  if (token) await context.sql`delete from sessions where token_hash = ${hashOf(token)}`;
  setCookie(context, reply, "", 0);
}

export async function walletOf({ sql }: Context, request: FastifyRequest): Promise<Address | null> {
  const token = tokenOf(request);
  if (!token) return null;
  const [session] = await sql<{ wallet: Address }[]>`
    select wallet from sessions where token_hash = ${hashOf(token)} and expires_at > now()`;
  return session?.wallet ?? null;
}

export async function requireWallet(context: Context, request: FastifyRequest): Promise<Address> {
  const wallet = await walletOf(context, request);
  if (!wallet) throw new HttpError(401, "sign_in_required", "Sign in with your wallet first");
  return wallet;
}

function tokenOf(request: FastifyRequest): string | null {
  const match = new RegExp(`(?:^|;\\s*)${COOKIE}=([\\w-]+)`).exec(request.headers.cookie ?? "");
  return match?.[1] ?? null;
}

function setCookie(context: Context, reply: FastifyReply, value: string, maxAge: number): void {
  const secure = context.webOrigin.startsWith("https:") ? "; Secure" : "";
  // Lax keeps other websites from using the session. Scripts cannot read it.
  reply.header(
    "set-cookie",
    `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`,
  );
}

function originOf(uri: string): string | null {
  return URL.canParse(uri) ? new URL(uri).origin : null;
}
