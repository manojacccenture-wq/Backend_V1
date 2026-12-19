import nodemailer from "nodemailer";

const DEFAULT_SMTP_HOST = "smtp.gmail.com";
const DEFAULT_SMTP_PORT = 465;
const DEFAULT_CONNECTION_TIMEOUT_MS = 6000;
const DEFAULT_GREETING_TIMEOUT_MS = 6000;
const DEFAULT_SOCKET_TIMEOUT_MS = 12000;
const DEFAULT_MAX_RETRIES = 1;
const RETRY_DELAY_MS = 350;

const TRANSIENT_ERROR_CODES = new Set([
  "ETIMEDOUT",
  "ECONNECTION",
  "ECONNRESET",
  "ESOCKET",
  "EAI_AGAIN",
  "ENOTFOUND",
]);

let cachedTransporter = null;
let cachedConfigSignature = null;

const parsePositiveInt = (value, fallback) => {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

const parseBoolean = (value, fallback) => {
  if (typeof value !== "string" || value.trim() === "") return fallback;
  const normalized = value.trim().toLowerCase();
  if (normalized === "true" || normalized === "1") return true;
  if (normalized === "false" || normalized === "0") return false;
  return fallback;
};

/**
 * Resolves SMTP configuration from standard SMTP_* env vars with fallback to
 * existing EMAIL_USER / EMAIL_PASS conventions. Never logs secrets.
 */
export const getSmtpConfig = () => {
  const host = (process.env.SMTP_HOST || DEFAULT_SMTP_HOST).trim();
  const port = parsePositiveInt(process.env.SMTP_PORT, DEFAULT_SMTP_PORT);
  const secure = parseBoolean(process.env.SMTP_SECURE, port === 465);
  const user = (process.env.SMTP_USER || process.env.EMAIL_USER || "").trim();
  const rawPass =
    process.env.SMTP_PASS ||
    process.env.SMTP_PASSWORD ||
    process.env.EMAIL_PASS ||
    "";
  // Google App Passwords are often pasted with spaces ("xxxx xxxx xxxx xxxx").
  const pass = rawPass.replace(/\s+/g, "");
  const from = (
    process.env.SMTP_FROM ||
    (user ? `"MSaaS" <${user}>` : "")
  ).trim();

  const connectionTimeout = parsePositiveInt(
    process.env.SMTP_CONNECTION_TIMEOUT,
    DEFAULT_CONNECTION_TIMEOUT_MS
  );
  const greetingTimeout = parsePositiveInt(
    process.env.SMTP_GREETING_TIMEOUT,
    DEFAULT_GREETING_TIMEOUT_MS
  );
  const socketTimeout = parsePositiveInt(
    process.env.SMTP_SOCKET_TIMEOUT,
    DEFAULT_SOCKET_TIMEOUT_MS
  );
  const maxRetries = parsePositiveInt(
    process.env.SMTP_MAX_RETRIES,
    DEFAULT_MAX_RETRIES
  );

  return {
    host,
    port,
    secure,
    user,
    pass,
    from,
    connectionTimeout,
    greetingTimeout,
    socketTimeout,
    maxRetries,
  };
};

const classifyErrorPhase = (error) => {
  const code = error?.code || "";
  const command = error?.command || "";
  const responseCode = Number(error?.responseCode);

  if (code === "EEMAIL_CONFIG") return "config";
  if (
    code === "EAUTH" ||
    command === "AUTH PLAIN" ||
    command === "AUTH LOGIN" ||
    responseCode === 535 ||
    responseCode === 534
  ) {
    return "authentication";
  }
  if (
    command === "CONN" ||
    code === "ETIMEDOUT" ||
    code === "ECONNECTION" ||
    code === "ECONNREFUSED" ||
    code === "ECONNRESET" ||
    code === "EDNS" ||
    code === "EAI_AGAIN" ||
    code === "ENOTFOUND" ||
    code === "ESOCKET"
  ) {
    return "connection";
  }
  return "delivery";
};

const isTransientError = (error) => {
  const code = error?.code || "";
  const responseCode = Number(error?.responseCode);
  if (TRANSIENT_ERROR_CODES.has(code)) return true;
  if (Number.isFinite(responseCode) && responseCode >= 400 && responseCode < 500) {
    return true;
  }
  return false;
};

const logSmtpDiagnostic = (level, payload) => {
  const logger = level === "error" ? console.error : console.info;
  logger("[SMTP]", JSON.stringify(payload));
};

const resetTransporter = () => {
  if (cachedTransporter) {
    try {
      cachedTransporter.close();
    } catch {
      // Ignore close errors during reset
    }
  }
  cachedTransporter = null;
  cachedConfigSignature = null;
};

const getTransporter = (config) => {
  if (!config.user || !config.pass) {
    const err = new Error(
      "Missing SMTP credentials: set EMAIL_USER/EMAIL_PASS (or SMTP_USER/SMTP_PASS)."
    );
    err.code = "EEMAIL_CONFIG";
    throw err;
  }

  // Non-pooled transport is intentional for Vercel serverless: idle pooled sockets
  // are silently dropped when a function container is frozen between invocations.
  const signature = [
    config.host,
    config.port,
    config.secure,
    config.user,
    config.connectionTimeout,
    config.greetingTimeout,
    config.socketTimeout,
  ].join("|");

  if (!cachedTransporter || cachedConfigSignature !== signature) {
    resetTransporter();
    cachedTransporter = nodemailer.createTransport({
      host: config.host,
      port: config.port,
      secure: config.secure,
      requireTLS: !config.secure && config.port === 587,
      family: 4,
      auth: {
        user: config.user,
        pass: config.pass,
      },
      tls: {
        servername: config.host,
        minVersion: "TLSv1.2",
      },
      connectionTimeout: config.connectionTimeout,
      greetingTimeout: config.greetingTimeout,
      socketTimeout: config.socketTimeout,
    });
    cachedConfigSignature = signature;
  }

  return cachedTransporter;
};

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export const verifyEmailTransport = async () => {
  const config = getSmtpConfig();
  const startedAt = Date.now();
  try {
    const transporter = getTransporter(config);
    await transporter.verify();
    logSmtpDiagnostic("info", {
      event: "smtp_verify_success",
      host: config.host,
      port: config.port,
      secure: config.secure,
      durationMs: Date.now() - startedAt,
    });
    return { ok: true, host: config.host, port: config.port, secure: config.secure };
  } catch (error) {
    logSmtpDiagnostic("error", {
      event: "smtp_verify_failure",
      host: config.host,
      port: config.port,
      secure: config.secure,
      connectionTimeoutMs: config.connectionTimeout,
      greetingTimeoutMs: config.greetingTimeout,
      phase: classifyErrorPhase(error),
      code: error?.code || null,
      command: error?.command || null,
      responseCode: error?.responseCode || null,
      durationMs: Date.now() - startedAt,
      message: error?.message || "Unknown SMTP verification error",
    });
    throw error;
  }
};

export const sendEmail = async ({ to, subject, html, operation = "send_email" }) => {
  const config = getSmtpConfig();
  const maxAttempts = config.maxRetries + 1;
  let lastError;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const startedAt = Date.now();
    try {
      const transporter = getTransporter(config);
      const info = await transporter.sendMail({
        from: config.from,
        to,
        subject,
        html,
      });

      logSmtpDiagnostic("info", {
        event: "smtp_send_success",
        operation,
        host: config.host,
        port: config.port,
        secure: config.secure,
        attempt,
        durationMs: Date.now() - startedAt,
        messageId: info?.messageId || null,
      });

      return info;
    } catch (error) {
      lastError = error;
      const phase = classifyErrorPhase(error);
      const willRetry = attempt < maxAttempts && isTransientError(error);

      logSmtpDiagnostic("error", {
        event: "smtp_send_failure",
        operation,
        host: config.host,
        port: config.port,
        secure: config.secure,
        connectionTimeoutMs: config.connectionTimeout,
        greetingTimeoutMs: config.greetingTimeout,
        attempt,
        maxAttempts,
        willRetry,
        phase,
        code: error?.code || null,
        command: error?.command || null,
        responseCode: error?.responseCode || null,
        durationMs: Date.now() - startedAt,
        message: error?.message || "Unknown SMTP error",
      });

      if (phase === "connection" || phase === "config") {
        resetTransporter();
      }

      if (!willRetry) {
        throw error;
      }

      await delay(RETRY_DELAY_MS * attempt);
    }
  }

  throw lastError;
};