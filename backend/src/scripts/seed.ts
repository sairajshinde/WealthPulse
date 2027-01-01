import bcrypt from "bcrypt";
import { calculateProjection, closeDB, connectDB, logger, ScenarioModel, UserModel } from "../app";

async function seed() {
  await connectDB();
  const pw = await bcrypt.hash("Password123!", 12);
  const user = await UserModel.findOneAndUpdate(
    { email: "investor@wealthpulse.io" },
    { $setOnInsert: { name: "Sairaj Shinde", email: "investor@wealthpulse.io", role: "user", passwordHash: pw } },
    { upsert: true, new: true }
  );
  const samples = [
    { label: "Conservative Index Mix (10y)", initialInvestment: 15000, annualInvestment: 6000, expectedReturn: 6.5, duration: 10 },
    { label: "Balanced Growth Plan (15y)", initialInvestment: 20000, annualInvestment: 10000, expectedReturn: 8.5, duration: 15 },
    { label: "Aggressive Retirement (25y)", initialInvestment: 10000, annualInvestment: 12000, expectedReturn: 10.2, duration: 25 },
  ];
  for (const s of samples) {
    if (!(await ScenarioModel.findOne({ userId: user._id, label: s.label }))) {
      const rows = calculateProjection(s);
      const last = rows[rows.length - 1];
      await ScenarioModel.create({ ...s, userId: user._id, finalValue: last.valueEndOfYear, totalInterest: last.totalInterest });
    }
  }
  logger.info("WealthPulse seed completed (idempotent)");
  await closeDB();
}
seed().then(() => process.exit(0)).catch((e) => { logger.fatal(e); process.exit(1); });
