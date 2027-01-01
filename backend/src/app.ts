import dotenv from "dotenv";
import crypto from "crypto";
import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";
import mongoose, { Schema, type Document, type Types } from "mongoose";
import express, { Router, type Request, type Response, type NextFunction, type RequestHandler } from "express";
import cors from "cors";
import helmet from "helmet";
import cookieParser from "cookie-parser";
import rateLimit from "express-rate-limit";
import pino from "pino";
import pinoHttp from "pino-http";
import swaggerJSDoc from "swagger-jsdoc";
import swaggerUi from "swagger-ui-express";
import { z, type ZodTypeAny } from "zod";

dotenv.config();
export const PORT = Number(process.env.PORT || 4005);
export const MONGO_URI = process.env.MONGO_URI || "mongodb://127.0.0.1:27017/wealthpulse";
const ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || "dev-only-access-secret-change-in-production";
const REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || "dev-only-refresh-secret-at-least-32-chars";
const ORIGINS = (process.env.CORS_ORIGIN || "http://localhost:4200").split(",").map((s) => s.trim());
const COOKIE = "wp_refresh_token";
export const logger = pino({ level: process.env.LOG_LEVEL || "info" });

export function calculateProjection(input: { initialInvestment: number; annualInvestment: number; expectedReturn: number; duration: number }) {
  const rows = [];
  let value = input.initialInvestment;
  for (let i = 0; i < input.duration; i++) {
    const year = i + 1;
    const interest = value * (input.expectedReturn / 100);
    value += interest + input.annualInvestment;
    const totalAmountInvested = input.initialInvestment + input.annualInvestment * year;
    const totalInterest = value - totalAmountInvested;
    rows.push({
      year,
      interest: Number(interest.toFixed(2)),
      valueEndOfYear: Number(value.toFixed(2)),
      annualInvestment: input.annualInvestment,
      totalInterest: Number(totalInterest.toFixed(2)),
      totalAmountInvested: Number(totalAmountInvested.toFixed(2)),
    });
  }
  return rows;
}

export interface IUser extends Document { name: string; email: string; passwordHash: string; role: "user" | "admin"; }
const userSchema = new Schema<IUser>({
  name: { type: String, required: true },
  email: { type: String, required: true, unique: true, lowercase: true },
  passwordHash: { type: String, required: true },
  role: { type: String, enum: ["user", "admin"], default: "user" },
}, { timestamps: true });

export interface IRefreshToken extends Document { userId: Types.ObjectId; jti: string; tokenHash: string; expiresAt: Date; revokedAt: Date | null; }
const refreshSchema = new Schema<IRefreshToken>({
  userId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
  jti: { type: String, required: true, unique: true },
  tokenHash: { type: String, required: true },
  expiresAt: { type: Date, required: true, index: { expires: 0 } },
  revokedAt: { type: Date, default: null },
});

export interface IScenario extends Document {
  userId: Types.ObjectId;
  label: string;
  initialInvestment: number;
  annualInvestment: number;
  expectedReturn: number;
  duration: number;
  finalValue: number;
  totalInterest: number;
}
const scenarioSchema = new Schema<IScenario>({
  userId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
  label: { type: String, required: true, trim: true },
  initialInvestment: { type: Number, required: true, min: 0 },
  annualInvestment: { type: Number, required: true, min: 0 },
  expectedReturn: { type: Number, required: true, min: 0, max: 100 },
  duration: { type: Number, required: true, min: 1, max: 60 },
  finalValue: { type: Number, required: true },
  totalInterest: { type: Number, required: true },
}, { timestamps: true });

export const UserModel = mongoose.model<IUser>("User", userSchema);
export const RefreshTokenModel = mongoose.model<IRefreshToken>("RefreshToken", refreshSchema);
export const ScenarioModel = mongoose.model<IScenario>("Scenario", scenarioSchema);

export async function connectDB() { mongoose.set("strictQuery", true); await mongoose.connect(MONGO_URI); }
export async function closeDB() { if (mongoose.connection.readyState !== 0) await mongoose.disconnect(); }

const hash = (s: string) => crypto.createHash("sha256").update(s).digest("hex");
const ah = (fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>): RequestHandler =>
  (req, res, next) => { Promise.resolve(fn(req, res, next)).catch(next); };
const validate = (schema: ZodTypeAny) => (req: Request, res: Response, next: NextFunction) => {
  const r = schema.safeParse(req.body);
  if (!r.success) { res.status(400).json({ success: false, message: "Validation failed", details: r.error.flatten().fieldErrors }); return; }
  req.body = r.data; next();
};

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express { interface Request { user?: { id: string; role: string; email: string; name: string }; } }
}
const auth: RequestHandler = ah(async (req, res, next) => {
  const h = req.headers.authorization;
  if (!h?.startsWith("Bearer ")) { res.status(401).json({ success: false, message: "Missing Bearer token" }); return; }
  try {
    const d = jwt.verify(h.slice(7), ACCESS_SECRET) as { sub: string; role: string; email: string; name: string };
    req.user = { id: d.sub, role: d.role, email: d.email, name: d.name };
    next();
  } catch { res.status(401).json({ success: false, message: "Invalid token" }); }
});

async function issueSession(user: IUser, res: Response) {
  const jti = crypto.randomUUID();
  const accessToken = jwt.sign({ sub: user.id, email: user.email, name: user.name, role: user.role }, ACCESS_SECRET, { expiresIn: "15m" });
  const refreshToken = jwt.sign({ sub: user.id, jti }, REFRESH_SECRET, { expiresIn: "7d" });
  const expiresAt = new Date(Date.now() + 7 * 86400 * 1000);
  await RefreshTokenModel.create({ userId: user._id, jti, tokenHash: hash(refreshToken), expiresAt });
  const sameSite = (process.env.COOKIE_SAMESITE as "lax" | "none" | "strict") || "lax";
  res.cookie(COOKIE, refreshToken, { httpOnly: true, sameSite, secure: sameSite === "none" || process.env.COOKIE_SECURE === "true", path: "/api/auth", expires: expiresAt });
  return { accessToken, user: { id: user.id, name: user.name, email: user.email, role: user.role } };
}

const scenarioInput = z.object({
  label: z.string().min(2).max(120),
  initialInvestment: z.coerce.number().min(0),
  annualInvestment: z.coerce.number().min(0),
  expectedReturn: z.coerce.number().min(0).max(100),
  duration: z.coerce.number().int().min(1).max(60),
});

export function createApp() {
  const app = express();
  app.use(helmet({ contentSecurityPolicy: false }));
  app.use(cors({ origin: (o, cb) => (!o || ORIGINS.includes(o) ? cb(null, true) : cb(new Error("CORS"))), credentials: true }));
  app.use(express.json());
  app.use(cookieParser());
  app.use(pinoHttp({ logger, autoLogging: { ignore: (r) => r.url === "/api/health" } }));
  app.use("/api", rateLimit({ windowMs: 15 * 60 * 1000, limit: 500 }));
  app.use("/api-docs", swaggerUi.serve, swaggerUi.setup(swaggerJSDoc({
    definition: { openapi: "3.0.3", info: { title: "WealthPulse API", version: "2.0.0" }, servers: [{ url: `http://localhost:${PORT}/api` }] },
    apis: [],
  })));

  const api = Router();
  api.get("/health", ah(async (_req, res) => {
    const ok = mongoose.connection.readyState === 1;
    res.status(ok ? 200 : 503).json({ status: ok ? "ok" : "error", db: ok ? "up" : "down", redis: "disabled", uptime: Math.floor(process.uptime()) });
  }));

  api.post("/projections/calculate", validate(scenarioInput.omit({ label: true })), ah(async (req, res) => {
    res.json({ success: true, data: calculateProjection(req.body) });
  }));

  api.post("/auth/login", validate(z.object({ email: z.string().email().transform((v) => v.toLowerCase()), password: z.string().min(1) })), ah(async (req, res) => {
    const u = await UserModel.findOne({ email: req.body.email });
    if (!u || !(await bcrypt.compare(req.body.password, u.passwordHash))) { res.status(401).json({ success: false, message: "Invalid credentials" }); return; }
    res.json({ success: true, data: await issueSession(u, res) });
  }));

  api.post("/auth/refresh", ah(async (req, res) => {
    const raw = req.cookies?.[COOKIE] as string | undefined;
    if (!raw) { res.status(401).json({ success: false, message: "No refresh token" }); return; }
    const p = jwt.verify(raw, REFRESH_SECRET) as { sub: string; jti: string };
    const stored = await RefreshTokenModel.findOne({ jti: p.jti });
    if (!stored || stored.revokedAt || stored.tokenHash !== hash(raw)) { res.status(401).json({ success: false, message: "Invalid token" }); return; }
    const u = await UserModel.findById(p.sub);
    if (!u) { res.status(401).json({ success: false, message: "User missing" }); return; }
    stored.revokedAt = new Date(); await stored.save();
    res.json({ success: true, data: await issueSession(u, res) });
  }));

  api.get("/scenarios", auth, ah(async (req, res) => {
    const list = await ScenarioModel.find({ userId: req.user!.id }).sort({ createdAt: -1 });
    res.json({ success: true, data: list.map((s) => ({ ...s.toObject(), id: s.id })) });
  }));

  api.post("/scenarios", auth, validate(scenarioInput), ah(async (req, res) => {
    const rows = calculateProjection(req.body);
    const last = rows[rows.length - 1];
    const doc = await ScenarioModel.create({
      ...req.body,
      userId: req.user!.id,
      finalValue: last.valueEndOfYear,
      totalInterest: last.totalInterest,
    });
    res.status(201).json({ success: true, data: { ...doc.toObject(), id: doc.id, projection: rows } });
  }));

  api.delete("/scenarios/:id", auth, ah(async (req, res) => {
    await ScenarioModel.deleteOne({ _id: req.params.id, userId: req.user!.id });
    res.json({ success: true });
  }));

  app.use("/api", api);
  app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
    logger.error({ err }, "Error");
    res.status(500).json({ success: false, message: "Internal server error" });
  });
  return app;
}

const serverlessApp = express();
let initPromise: Promise<void> | null = null;
async function ensureConnected(): Promise<void> {
  if (!initPromise) {
    initPromise = connectDB().catch((err) => {
      initPromise = null;
      throw err;
    });
  }
  return initPromise;
}
serverlessApp.use((req, _res, next) => {
  ensureConnected()
    .then(() => next())
    .catch((err) => {
      if (req.path === "/api/health" || req.path.startsWith("/api-docs")) return next();
      return next(err);
    });
});
serverlessApp.use(createApp());
export default serverlessApp;
