// Solana Pay transaction request: the POST to the link (E-09).
//
// Follows the Solana Pay specification at solana-foundation/pay 8e1b87c,
// "POST Request" and "POST Response": the wallet POSTs {"account": <base58>}
// and the application answers {"transaction": <base64>} with an optional
// "message". fetch is passed in, so the tests need no network.

import {
  isJsonObject,
  parseJson,
  readAnswer,
  RPC_TIMEOUT_MS,
  withTimeout,
  type Fetch,
  type FetchResponse,
} from "@limen/preflight";
import { URL } from "whatwg-url-minimum";

export interface TransactionResponse {
  readonly transaction: string;
  readonly message: string | null;
}

export class RequestError extends Error {
  readonly reason:
    | "http"
    | "not-json"
    | "no-transaction"
    | "redirected"
    | "url-not-exact"
    | "no-final-url"
    | "timeout";
  constructor(reason: RequestError["reason"], message: string) {
    super(message);
    this.reason = reason;
  }
}

export interface RawFetchResponse {
  readonly ok: boolean;
  readonly status: number;
  readonly url: string;
  text(): Promise<string>;
}

export type RawFetch = (
  url: string,
  init: Parameters<Fetch>[1],
) => Promise<RawFetchResponse>;

/**
 * Wraps a runtime fetch into @limen/preflight's plain-data Fetch. A rejection
 * before headers arrive propagates so callers report an unreachable host; a
 * failure while reading the arrived response body resolves with
 * bodyReadFailed: true so callers report an incomplete answer instead.
 */
export function plainFetch(rawFetch: RawFetch): Fetch {
  return async (url, init) => {
    const response = await rawFetch(url, init);
    try {
      const { ok, status, url: finalUrl } = response;
      const text = await response.text();
      return { ok, status, url: finalUrl, text };
    } catch {
      return {
        ok: false,
        status: 0,
        url: "",
        text: "",
        bodyReadFailed: true,
      };
    }
  };
}

const withoutFragment = (url: string): string => {
  const hash = url.indexOf("#");
  return hash < 0 ? url : url.slice(0, hash);
};

function normalizedUrl(raw: string): string | null {
  try {
    const parsed = new URL(raw);
    parsed.hash = "";
    return parsed.href;
  } catch {
    return null;
  }
}

/**
 * POSTs the account to the link. The answer, its body read as text, must
 * arrive within timeoutMs, or the request fails with a timeout. The fetch
 * gives plain data ({ ok, status, url, text }, @limen/preflight's Fetch), and
 * the text is parsed here, so no method is called on what it returns.
 */
export async function requestTransaction(
  fetch: Fetch,
  link: string,
  account: string,
  timeoutMs: number = RPC_TIMEOUT_MS,
): Promise<TransactionResponse> {
  if (link === "") {
    throw new RequestError(
      "http",
      "limen was given no request link, so limen could not tell where to ask",
    );
  }
  const late = new RequestError(
    "timeout",
    `the link did not answer within ${timeoutMs / 1000} seconds`,
  );
  let raw: unknown;
  try {
    raw = await withTimeout(
      fetch(link, {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ account }),
      }),
      timeoutMs,
      () => late,
    );
  } catch (error) {
    throw error === late
      ? late
      : new RequestError("http", "the link could not be reached");
  }
  let response: FetchResponse;
  try {
    response = readAnswer(raw);
  } catch (error) {
    throw new RequestError(
      "http",
      error instanceof Error ? error.message : "the answer could not be read",
    );
  }
  if (response.bodyReadFailed === true) {
    throw new RequestError("http", "limen could not read a complete answer");
  }
  // fetch follows redirects, and its answer's url is the final URL with no
  // fragment (on Android, the URL OkHttp last requested). Any difference
  // from the link, or no URL at all, is refused, so limen shows only what
  // the link itself answered. A 307 or 308 redirect has already resent the
  // POST, account included, to wherever it pointed (README). An answer with
  // no final URL is not called redirected: limen cannot tell where it came
  // from (the audit of 6c4e64e, Major 9). When the final URL and link normalize
  // to the same WHATWG URL, the refusal states that the final URL was not
  // written as configured rather than calling it another address (the audit of
  // 451aa8d, Major 2).
  if (response.url === "") {
    throw new RequestError(
      "no-final-url",
      "the answer gave no final URL, so limen cannot confirm it came from the link and will not show what it answered",
    );
  }
  if (withoutFragment(response.url) !== withoutFragment(link)) {
    const normalizedResponse = normalizedUrl(response.url);
    const normalizedLink = normalizedUrl(link);
    if (
      normalizedResponse !== null &&
      normalizedLink !== null &&
      normalizedResponse === normalizedLink
    ) {
      throw new RequestError(
        "url-not-exact",
        "the final URL was not written exactly as configured, so limen will not show what it answered",
      );
    }
    if (normalizedResponse === null || normalizedLink === null) {
      throw new RequestError(
        "no-final-url",
        "the final URL or request link is not a valid URL, so limen cannot confirm the answer came from the link and will not show what it answered",
      );
    }
    throw new RequestError(
      "redirected",
      "the request was redirected to another address, so limen will not show what it answered",
    );
  }
  if (response.status === 0) {
    throw new RequestError(
      "http",
      "the answer gave no HTTP status, so limen could not tell whether the request succeeded",
    );
  }
  if (!response.ok) {
    throw new RequestError(
      "http",
      response.status >= 200 && response.status <= 299
        ? "the answer was not marked ok, so limen could not tell whether the request succeeded"
        : `the link answered HTTP ${response.status}`,
    );
  }
  // Read by the package's one JSON reader, as every RPC answer is, so an
  // answer that names a member twice holds no transaction limen reads (the
  // audit of 6c4e64e, Major 1, swept to the link's answer).
  const parsed = parseJson(response.text);
  if (!parsed.ok) {
    throw new RequestError(
      "not-json",
      parsed.problem === "repeated-member"
        ? "the link's answer names a member twice"
        : "the link did not answer with JSON",
    );
  }
  const body = parsed.value;
  if (!isJsonObject(body)) {
    throw new RequestError(
      "not-json",
      "the link did not answer with an object",
    );
  }
  const transaction = body.get("transaction");
  const message = body.get("message");
  if (transaction === undefined || transaction === null || transaction === "") {
    throw new RequestError("no-transaction", "the answer holds no transaction");
  }
  if (typeof transaction !== "string") {
    throw new RequestError(
      "no-transaction",
      "the answer's transaction field is not text",
    );
  }
  return {
    transaction,
    message: typeof message === "string" && message.length > 0 ? message : null,
  };
}

/**
 * The text shown on the Stopped step when a request, wallet or signing step
 * fails; an absent, blank or unreadable message yields "limen could not tell".
 */
export function stoppedReason(error: unknown): string {
  try {
    const text =
      error instanceof Error
        ? error.message
        : typeof error === "string"
          ? error
          : "";
    return text.trim().length > 0
      ? text
      : "limen could not tell why the request stopped";
  } catch {
    return "limen could not tell why the request stopped";
  }
}
