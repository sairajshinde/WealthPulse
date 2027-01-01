import { closeDB, connectDB, createApp, logger, PORT } from "./app";
async function main() {
  await connectDB();
  const s = createApp().listen(PORT, () => logger.info({ port: PORT }, "WealthPulse API started"));
  const stop = () => s.close(async () => { await closeDB(); process.exit(0); });
  process.on("SIGTERM", stop); process.on("SIGINT", stop);
}
main().catch((e) => { logger.fatal(e); process.exit(1); });
