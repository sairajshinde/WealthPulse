import express from "express";
import { connectDB, createApp } from "./app";

const app = express();
let readyPromise: Promise<void> | null = null;

async function ensureReady(): Promise<void> {
  if (!readyPromise) {
    readyPromise = connectDB().catch((err) => {
      readyPromise = null;
      throw err;
    });
  }
  return readyPromise;
}

const innerApp = createApp();

app.use((_req, _res, next) => {
  ensureReady()
    .then(() => next())
    .catch(next);
});

app.use(innerApp);

export default app;

