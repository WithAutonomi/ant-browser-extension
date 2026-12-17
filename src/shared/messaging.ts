import type {
  BackgroundRequest,
  Envelope,
  HostRequest,
  MessageTarget,
  Reply,
  ResponseOf,
  SerializedError,
} from "./protocol.js";

/** An error that crossed a message boundary, keeping the SDK's error code. */
export class RemoteError extends Error {
  readonly code?: string;

  constructor(error: SerializedError) {
    super(error.message);
    this.name = "RemoteError";
    if (error.code) this.code = error.code;
  }
}

export function serializeError(error: unknown): SerializedError {
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    const cause = (error as { cause?: unknown }).cause;
    const detail = cause instanceof Error && !error.message.includes(cause.message) ? `: ${cause.message}` : "";
    return typeof code === "string" ? { message: error.message + detail, code } : { message: error.message + detail };
  }
  return { message: String(error) };
}

export async function sendRequest<Request extends BackgroundRequest>(
  target: MessageTarget,
  request: Request,
): Promise<ResponseOf<Request>> {
  const envelope: Envelope<Request> = { target, request };
  const reply = (await chrome.runtime.sendMessage(envelope)) as Reply<ResponseOf<Request>> | undefined;
  if (!reply) throw new Error(`No ${target} context answered the ${request.type} request`);
  if (!reply.ok) throw new RemoteError(reply.error);
  return reply.value;
}

/** Ask the background context, which owns or relays requests to the network host. */
export function askBackground<Request extends BackgroundRequest>(request: Request): Promise<ResponseOf<Request>> {
  return sendRequest("background", request);
}

/**
 * Register a handler for envelopes addressed to `target`.
 *
 * Messages addressed elsewhere are ignored without claiming the response
 * channel, so the intended context can answer.
 */
export function serveRequests<Request extends BackgroundRequest | HostRequest>(
  target: MessageTarget,
  handle: (request: Request, sender: chrome.runtime.MessageSender) => Promise<unknown>,
): void {
  chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
    const envelope = message as Partial<Envelope<Request>> | undefined;
    if (envelope?.target !== target || !envelope.request) return false;
    handle(envelope.request, sender).then(
      (value) => sendResponse({ ok: true, value } satisfies Reply<unknown>),
      (error: unknown) => sendResponse({ ok: false, error: serializeError(error) } satisfies Reply<unknown>),
    );
    return true;
  });
}
