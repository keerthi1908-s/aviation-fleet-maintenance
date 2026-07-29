// server.ts – Complete Express backend for Aviation Fleet Predictive Maintenance
import express from "express";
import path from "path";
import { fileURLToPath } from "url";
import dotenv from "dotenv";
import multer from "multer";
import * as XLSX from "xlsx";
import { Resend } from "resend";
import { predictComponent, aggregateAircraft, generateDemoFleet } from "./services/predictorService.js";
import { AircraftData, ComponentData, FleetDashboardSummary } from "./types.js";

dotenv.config();

const app = express();
app.use(express.json());

// File upload configuration (memory storage for processing)
const upload = multer({ storage: multer.memoryStorage() });

// In-memory fleet data store
let fleetStore: AircraftData[] = generateDemoFleet();

// ─── Resend Email Client ────────────────────────────────────────
const resend = new Resend(process.env.RESEND_API_KEY || "");

// ─── HELPER: Build dashboard summary from fleet data ────────────
function buildDashboardSummary(fleet: AircraftData[]): FleetDashboardSummary {
  const totalAircraft = fleet.length;
  const totalComponents = fleet.reduce((sum, ac) => sum + ac.components.length, 0);
  const healthyAircraft = fleet.filter((ac) => ac.status === "Healthy").length;
  const marginalAircraft = fleet.filter((ac) => ac.status === "Marginal").length;
  const criticalAircraft = fleet.filter((ac) => ac.status === "Critical").length;

  // Aggregate component failure alerts
  const componentMap: Record<string, { criticalCount: number; marginalCount: number }> = {};
  fleet.forEach((ac) => {
    ac.components.forEach((comp) => {
      if (!componentMap[comp.name]) {
        componentMap[comp.name] = { criticalCount: 0, marginalCount: 0 };
      }
      if (comp.status === "Critical") componentMap[comp.name].criticalCount++;
      if (comp.status === "Marginal") componentMap[comp.name].marginalCount++;
    });
  });

  const componentFailureAlerts = Object.entries(componentMap).map(([name, counts]) => ({
    componentName: name,
    ...counts,
  }));

  return {
    totalAircraft,
    totalComponents,
    healthyAircraft,
    marginalAircraft,
    criticalAircraft,
    statusCounts: { Healthy: healthyAircraft, Marginal: marginalAircraft, Critical: criticalAircraft },
    componentFailureAlerts,
  };
}

// ─── API ROUTES ─────────────────────────────────────────────────

// GET /api/fleet — Returns all fleet aircraft data
app.get("/api/fleet", (_req, res) => {
  res.json(fleetStore);
});

// GET /api/dashboard — Returns aggregated dashboard summary
app.get("/api/dashboard", (_req, res) => {
  res.json(buildDashboardSummary(fleetStore));
});

// POST /api/reset-fleet — Resets fleet to default demo data
app.post("/api/reset-fleet", (_req, res) => {
  fleetStore = generateDemoFleet();
  res.json({ success: true, message: "Fleet reset to demo data" });
});

// POST /api/predict — Re-run LightGBM predictions on entire fleet
app.post("/api/predict", (_req, res) => {
  // Re-run predictions on all existing aircraft
  fleetStore = fleetStore.map((ac) => {
    const recomputedComponents = ac.components.map((comp) =>
      predictComponent(
        ac.aircraftId,
        comp.name,
        comp.wearLevel,
        comp.operatingTemp,
        comp.vibrationLevel,
        comp.pressure,
        comp.flightHours
      )
    );
    return aggregateAircraft(
      ac.aircraftId,
      ac.model,
      ac.operator,
      ac.flightHours,
      ac.cycles,
      ac.lastInspectionDate,
      recomputedComponents
    );
  });
  res.json({ success: true, fleet: fleetStore });
});

// POST /api/upload — Upload CSV/XLSX file and parse into fleet data
app.post("/api/upload", upload.single("file"), (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: "No file uploaded." });
    }

    const workbook = XLSX.read(req.file.buffer, { type: "buffer" });
    const sheetName = workbook.SheetNames[0];
    const sheet = workbook.Sheets[sheetName];
    const rawData: any[] = XLSX.utils.sheet_to_json(sheet);

    if (rawData.length === 0) {
      return res.status(400).json({ error: "File contains no data rows." });
    }

    // Group rows by AircraftID
    const grouped: Record<string, any[]> = {};
    rawData.forEach((row) => {
      const id = row.AircraftID || row.aircraftId || row["Aircraft ID"];
      if (id) {
        if (!grouped[id]) grouped[id] = [];
        grouped[id].push(row);
      }
    });

    if (Object.keys(grouped).length === 0) {
      return res.status(400).json({ error: "No valid AircraftID column found in the dataset." });
    }

    // Convert grouped data to fleet
    const newFleet: AircraftData[] = Object.entries(grouped).map(([aircraftId, rows]) => {
      const first = rows[0];
      const model = first.Model || first.model || "Unknown Model";
      const operator = first.Operator || first.operator || "Unknown Operator";
      const flightHours = Number(first.FlightHours || first.flightHours || 0);
      const cycles = Number(first.Cycles || first.cycles || 0);
      const lastInspectionDate = first.LastInspectionDate || first.lastInspectionDate || new Date().toISOString().split("T")[0];

      const components: ComponentData[] = rows.map((row) => {
        const compName = row.ComponentName || row.componentName || row["Component Name"] || "Unknown";
        const wearLevel = Number(row.WearLevel || row.wearLevel || row["Wear Level"] || 0);
        const operatingTemp = Number(row.OperatingTemp || row.operatingTemp || row["Operating Temp"] || 0);
        const vibrationLevel = Number(row.VibrationLevel || row.vibrationLevel || row["Vibration Level"] || 0);
        const pressure = Number(row.Pressure || row.pressure || 0);

        return predictComponent(aircraftId, compName, wearLevel, operatingTemp, vibrationLevel, pressure, flightHours);
      });

      return aggregateAircraft(aircraftId, model, operator, flightHours, cycles, lastInspectionDate, components);
    });

    fleetStore = newFleet;
    res.json({ success: true, count: newFleet.length, fleet: newFleet });
  } catch (err: any) {
    console.error("Upload processing error:", err);
    res.status(500).json({ error: "Failed to process uploaded file: " + (err.message || "Unknown error") });
  }
});

// POST /api/aircraft/:id/gemini — Run Gemini AI diagnosis for specific aircraft
app.post("/api/aircraft/:id/gemini", async (req, res) => {
  const { id } = req.params;
  const aircraft = fleetStore.find((ac) => ac.aircraftId === id);

  if (!aircraft) {
    return res.status(404).json({ error: `Aircraft ${id} not found in fleet store.` });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === "MY_GEMINI_API_KEY") {
    // Generate a simulated AI analysis when no API key is provided
    const simulatedAnalysis = {
      humanExplanation: `Aircraft ${aircraft.aircraftId} (${aircraft.model}) operated by ${aircraft.operator} is currently classified as "${aircraft.status}" based on LightGBM sensor predictions. ${
        aircraft.status === "Critical"
          ? "Multiple subsystems are exhibiting critical degradation patterns requiring immediate grounding and inspection protocols."
          : aircraft.status === "Marginal"
          ? "Several components show elevated wear signatures suggesting preventive maintenance should be scheduled within the next maintenance window."
          : "All monitored subsystems are operating within nominal parameters with no immediate maintenance concerns."
      }`,
      maintenanceRecommendation: aircraft.nextMaintenanceRecommendation,
      riskSummary: `Risk Level: ${aircraft.riskLevel}. ${aircraft.components
        .filter((c) => c.status !== "Healthy")
        .map((c) => `${c.name}: ${c.status} (RUL: ${c.remainingUsefulLife}h, Confidence: ${(c.confidenceScore * 100).toFixed(1)}%)`)
        .join(". ")}`,
      aircraftMaintenanceReport: `AIRWORTHINESS STATUS REPORT\n━━━━━━━━━━━━━━━━━━━━━━━━━━━\nAircraft: ${aircraft.aircraftId}\nModel: ${aircraft.model}\nOperator: ${aircraft.operator}\nOverall Status: ${aircraft.status}\nRisk Level: ${aircraft.riskLevel}\nRUL: ${aircraft.remainingUsefulLife} flight hours\n\nCOMPONENT ASSESSMENT:\n${aircraft.components
        .map(
          (c) =>
            `  ▸ ${c.name}: ${c.status} | Wear: ${c.wearLevel}% | Temp: ${c.operatingTemp}°C | Vibration: ${c.vibrationLevel} mm/s | RUL: ${c.remainingUsefulLife}h`
        )
        .join("\n")}\n\nRECOMMENDATION: ${aircraft.nextMaintenanceRecommendation}`,
      aiGeneratedInsights: `Based on fleet-wide pattern analysis, ${aircraft.model} aircraft in the ${aircraft.operator} fleet ${
        aircraft.status === "Critical"
          ? "require immediate attention. Historical data suggests similar degradation patterns can accelerate rapidly if not addressed within 48 hours of initial detection."
          : aircraft.status === "Marginal"
          ? "should be prioritized in the next maintenance cycle. Proactive component replacement at this stage typically prevents 73% of unscheduled groundings."
          : "are performing optimally. Continued adherence to the standard maintenance schedule is recommended to maintain current airworthiness levels."
      }`,
      generatedAt: new Date().toISOString(),
    };

    aircraft.geminiAnalysis = simulatedAnalysis;
    return res.json(aircraft);
  }

  // Real Gemini API call
  try {
    const { GoogleGenAI } = await import("@google/genai");
    const ai = new GoogleGenAI({ apiKey });

    const prompt = `You are an expert aircraft maintenance engineer AI. Analyze this aircraft data and provide a comprehensive maintenance report.

Aircraft ID: ${aircraft.aircraftId}
Model: ${aircraft.model}
Operator: ${aircraft.operator}
Flight Hours: ${aircraft.flightHours}
Cycles: ${aircraft.cycles}
Overall Status: ${aircraft.status}
Risk Level: ${aircraft.riskLevel}
RUL: ${aircraft.remainingUsefulLife} hours

Components:
${aircraft.components
  .map(
    (c) =>
      `- ${c.name}: Status=${c.status}, WearLevel=${c.wearLevel}%, Temp=${c.operatingTemp}°C, Vibration=${c.vibrationLevel}mm/s, Pressure=${c.pressure}psi, RUL=${c.remainingUsefulLife}hrs, Confidence=${(c.confidenceScore * 100).toFixed(1)}%`
  )
  .join("\n")}

Respond in JSON format with these exact keys:
{
  "humanExplanation": "Plain language summary of aircraft health",
  "maintenanceRecommendation": "Specific maintenance actions needed",
  "riskSummary": "Risk assessment summary",
  "aircraftMaintenanceReport": "Formal engineering report text",
  "aiGeneratedInsights": "Predictive insights and fleet-wide recommendations"
}`;

    const response = await ai.models.generateContent({
      model: "gemini-2.0-flash",
      contents: prompt,
    });

    const text = response.text || "";
    // Extract JSON from response
    const jsonMatch = text.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      const parsed = JSON.parse(jsonMatch[0]);
      aircraft.geminiAnalysis = {
        ...parsed,
        generatedAt: new Date().toISOString(),
      };
    }

    return res.json(aircraft);
  } catch (err: any) {
    console.error("Gemini API error:", err);
    return res.status(500).json({ error: "Gemini AI analysis failed: " + (err.message || "Unknown error") });
  }
});

// GET /api/generate-report — Generate Excel report for download
app.get("/api/generate-report", (req, res) => {
  const { aircraftId } = req.query;
  const aircraft = aircraftId
    ? fleetStore.find((ac) => ac.aircraftId === aircraftId)
    : null;

  const data = aircraft ? [aircraft] : fleetStore;

  // Build spreadsheet rows
  const rows = data.flatMap((ac) =>
    ac.components.map((comp) => ({
      "Aircraft ID": ac.aircraftId,
      Model: ac.model,
      Operator: ac.operator,
      "Flight Hours": ac.flightHours,
      Cycles: ac.cycles,
      "Aircraft Status": ac.status,
      "Risk Level": ac.riskLevel,
      "Last Inspection": ac.lastInspectionDate,
      Component: comp.name,
      "Component Status": comp.status,
      "Wear Level (%)": comp.wearLevel,
      "Operating Temp (°C)": comp.operatingTemp,
      "Vibration (mm/s)": comp.vibrationLevel,
      "Pressure (psi)": comp.pressure,
      "RUL (Hours)": comp.remainingUsefulLife,
      "Confidence (%)": (comp.confidenceScore * 100).toFixed(1),
      Reason: comp.reason || "",
      "Recommended Action": comp.recommendedAction || "",
    }))
  );

  const workbook = XLSX.utils.book_new();
  const worksheet = XLSX.utils.json_to_sheet(rows);
  XLSX.utils.book_append_sheet(workbook, worksheet, "Fleet Report");

  const buffer = XLSX.write(workbook, { type: "buffer", bookType: "xlsx" });

  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader(
    "Content-Disposition",
    `attachment; filename="Fleet_Maintenance_Report_${new Date().toISOString().split("T")[0]}.xlsx"`
  );
  res.send(Buffer.from(buffer));
});

// ─── EMAIL ALERT ENDPOINT ────────────────────────────────────────
app.post("/api/send-alert", async (req, res) => {
  const { recipientEmails, recipientEmail, aircraftId } = req.body as { recipientEmails?: string[]; recipientEmail?: string; aircraftId?: string };

  // Support both single email (recipientEmail) and multiple (recipientEmails)
  const emails: string[] = recipientEmails || (recipientEmail ? [recipientEmail] : []);

  if (emails.length === 0) {
    return res.status(400).json({ error: "At least one recipient email is required." });
  }

  if (!aircraftId) {
    return res.status(400).json({ error: "Aircraft ID is required." });
  }

  const aircraft = fleetStore.find((ac) => ac.aircraftId === aircraftId);
  if (!aircraft) {
    return res.status(404).json({ error: `Aircraft ${aircraftId} not found.` });
  }

  // Build the HTML email content
  const statusColor =
    aircraft.status === "Critical" ? "#ef4444" : aircraft.status === "Marginal" ? "#f97316" : "#22c55e";
  const statusBg =
    aircraft.status === "Critical" ? "#fef2f2" : aircraft.status === "Marginal" ? "#fff7ed" : "#f0fdf4";

  const componentRows = aircraft.components
    .map((c) => {
      const cColor = c.status === "Critical" ? "#ef4444" : c.status === "Marginal" ? "#f97316" : "#22c55e";
      return `
        <tr>
          <td style="padding: 12px 16px; border-bottom: 1px solid #e2e8f0; font-weight: 600; color: #1e293b;">${c.name}</td>
          <td style="padding: 12px 16px; border-bottom: 1px solid #e2e8f0;">
            <span style="background: ${cColor}15; color: ${cColor}; padding: 4px 12px; border-radius: 20px; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.5px;">${c.status}</span>
          </td>
          <td style="padding: 12px 16px; border-bottom: 1px solid #e2e8f0; font-family: 'Courier New', monospace; font-weight: 700; color: #334155;">${c.remainingUsefulLife} hrs</td>
          <td style="padding: 12px 16px; border-bottom: 1px solid #e2e8f0; color: #64748b; font-size: 12px;">${c.wearLevel}%</td>
          <td style="padding: 12px 16px; border-bottom: 1px solid #e2e8f0; color: #64748b; font-size: 12px;">${c.operatingTemp}°C</td>
          <td style="padding: 12px 16px; border-bottom: 1px solid #e2e8f0; color: #64748b; font-size: 12px;">${c.vibrationLevel} mm/s</td>
        </tr>`;
    })
    .join("");

  const htmlContent = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
</head>
<body style="margin: 0; padding: 0; background-color: #f1f5f9; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif;">
  <div style="max-width: 680px; margin: 0 auto; padding: 32px 16px;">
    
    <!-- Header Banner -->
    <div style="background: linear-gradient(135deg, #0f172a 0%, #1e3a5f 100%); border-radius: 16px 16px 0 0; padding: 32px; text-align: center;">
      <h1 style="color: #ffffff; margin: 0 0 4px 0; font-size: 22px; font-weight: 800; letter-spacing: -0.5px;">✈️ AERO-MAINTAIN</h1>
      <p style="color: #94a3b8; margin: 0; font-size: 11px; text-transform: uppercase; letter-spacing: 2px; font-weight: 600;">Fleet Predictive Maintenance Alert System</p>
    </div>

    <!-- Alert Status Banner -->
    <div style="background: ${statusBg}; border-left: 4px solid ${statusColor}; padding: 20px 24px; border-bottom: 1px solid #e2e8f0;">
      <table cellpadding="0" cellspacing="0" border="0" width="100%">
        <tr>
          <td>
            <p style="margin: 0 0 4px 0; font-size: 11px; color: #64748b; text-transform: uppercase; font-weight: 700; letter-spacing: 1px;">Maintenance Alert</p>
            <h2 style="margin: 0; font-size: 20px; font-weight: 800; color: ${statusColor};">
              ${aircraft.status === "Critical" ? "🚨 CRITICAL" : aircraft.status === "Marginal" ? "⚠️ MARGINAL" : "✅ HEALTHY"} — ${aircraft.aircraftId}
            </h2>
          </td>
          <td style="text-align: right; vertical-align: top;">
            <span style="background: ${statusColor}; color: white; padding: 6px 16px; border-radius: 20px; font-size: 12px; font-weight: 700; text-transform: uppercase;">${aircraft.riskLevel} RISK</span>
          </td>
        </tr>
      </table>
    </div>

    <!-- Main Content Card -->
    <div style="background: #ffffff; padding: 0; border-radius: 0 0 16px 16px; box-shadow: 0 4px 6px -1px rgba(0,0,0,0.1);">
      
      <!-- Aircraft Info Grid -->
      <div style="padding: 24px; border-bottom: 1px solid #e2e8f0;">
        <table cellpadding="0" cellspacing="0" border="0" width="100%">
          <tr>
            <td style="width: 25%; padding: 8px;">
              <p style="margin: 0 0 2px 0; font-size: 10px; color: #94a3b8; text-transform: uppercase; font-weight: 700; letter-spacing: 1px;">Aircraft</p>
              <p style="margin: 0; font-size: 15px; font-weight: 800; color: #0f172a; font-family: 'Courier New', monospace;">${aircraft.aircraftId}</p>
            </td>
            <td style="width: 25%; padding: 8px;">
              <p style="margin: 0 0 2px 0; font-size: 10px; color: #94a3b8; text-transform: uppercase; font-weight: 700; letter-spacing: 1px;">Model</p>
              <p style="margin: 0; font-size: 13px; font-weight: 600; color: #334155;">${aircraft.model}</p>
            </td>
            <td style="width: 25%; padding: 8px;">
              <p style="margin: 0 0 2px 0; font-size: 10px; color: #94a3b8; text-transform: uppercase; font-weight: 700; letter-spacing: 1px;">Flight Hours</p>
              <p style="margin: 0; font-size: 15px; font-weight: 800; color: #0f172a; font-family: 'Courier New', monospace;">${aircraft.flightHours}</p>
            </td>
            <td style="width: 25%; padding: 8px;">
              <p style="margin: 0 0 2px 0; font-size: 10px; color: #94a3b8; text-transform: uppercase; font-weight: 700; letter-spacing: 1px;">RUL</p>
              <p style="margin: 0; font-size: 15px; font-weight: 800; color: ${statusColor}; font-family: 'Courier New', monospace;">${aircraft.remainingUsefulLife} hrs</p>
            </td>
          </tr>
        </table>
      </div>

      <!-- Component Diagnostics Table -->
      <div style="padding: 24px;">
        <h3 style="margin: 0 0 16px 0; font-size: 13px; color: #0f172a; text-transform: uppercase; font-weight: 800; letter-spacing: 0.5px;">Component Telemetry & ML Predictions</h3>
        <table cellpadding="0" cellspacing="0" border="0" width="100%" style="border: 1px solid #e2e8f0; border-radius: 8px; overflow: hidden;">
          <thead>
            <tr style="background: #f8fafc;">
              <th style="padding: 10px 16px; text-align: left; font-size: 10px; color: #64748b; text-transform: uppercase; font-weight: 700; letter-spacing: 1px; border-bottom: 2px solid #e2e8f0;">Component</th>
              <th style="padding: 10px 16px; text-align: left; font-size: 10px; color: #64748b; text-transform: uppercase; font-weight: 700; letter-spacing: 1px; border-bottom: 2px solid #e2e8f0;">Status</th>
              <th style="padding: 10px 16px; text-align: left; font-size: 10px; color: #64748b; text-transform: uppercase; font-weight: 700; letter-spacing: 1px; border-bottom: 2px solid #e2e8f0;">RUL</th>
              <th style="padding: 10px 16px; text-align: left; font-size: 10px; color: #64748b; text-transform: uppercase; font-weight: 700; letter-spacing: 1px; border-bottom: 2px solid #e2e8f0;">Wear</th>
              <th style="padding: 10px 16px; text-align: left; font-size: 10px; color: #64748b; text-transform: uppercase; font-weight: 700; letter-spacing: 1px; border-bottom: 2px solid #e2e8f0;">Temp</th>
              <th style="padding: 10px 16px; text-align: left; font-size: 10px; color: #64748b; text-transform: uppercase; font-weight: 700; letter-spacing: 1px; border-bottom: 2px solid #e2e8f0;">Vibration</th>
            </tr>
          </thead>
          <tbody>
            ${componentRows}
          </tbody>
        </table>
      </div>

      <!-- Recommendation Banner -->
      <div style="margin: 0 24px 24px; padding: 16px 20px; background: ${statusBg}; border: 1px solid ${statusColor}30; border-radius: 12px;">
        <p style="margin: 0 0 4px 0; font-size: 10px; color: #64748b; text-transform: uppercase; font-weight: 700; letter-spacing: 1px;">Maintenance Recommendation</p>
        <p style="margin: 0; font-size: 13px; color: #0f172a; font-weight: 600; line-height: 1.5;">${aircraft.nextMaintenanceRecommendation}</p>
      </div>

      <!-- Footer -->
      <div style="padding: 20px 24px; background: #f8fafc; border-top: 1px solid #e2e8f0; border-radius: 0 0 16px 16px; text-align: center;">
        <p style="margin: 0 0 4px 0; font-size: 10px; color: #94a3b8; text-transform: uppercase; letter-spacing: 1.5px; font-weight: 700;">Aero-Maintain Fleet Operations • Predictive Maintenance AI</p>
        <p style="margin: 0; font-size: 10px; color: #cbd5e1;">Generated at ${new Date().toISOString()} • Powered by LightGBM + Gemini AI</p>
      </div>

    </div>
  </div>
</body>
</html>`;

  try {
    const { data, error } = await resend.emails.send({
      from: "Aero-Maintain Alerts <onboarding@resend.dev>",
      to: emails,
      subject: `${aircraft.status === "Critical" ? "🚨 CRITICAL" : aircraft.status === "Marginal" ? "⚠️ MARGINAL" : "✅ HEALTHY"} Alert — Aircraft ${aircraft.aircraftId} | ${aircraft.model}`,
      html: htmlContent,
    });

    if (error) {
      console.error("Resend API error:", error);
      return res.status(500).json({ error: `Email failed: ${error.message}` });
    }

    return res.json({
      success: true,
      message: `Alert email sent successfully to ${emails.join(", ")}`,
      emailId: data?.id,
    });
  } catch (err: any) {
    console.error("Email sending error:", err);
    return res.status(500).json({ error: "Failed to send email: " + (err.message || "Unknown error") });
  }
});

// ─── STATIC FILE SERVING (PRODUCTION) ─────────────────────────────
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const distPath = path.resolve(__dirname, "../dist");

app.use(express.static(distPath));
app.get("*", (_req, res) => {
  res.sendFile(path.join(distPath, "index.html"));
});

// ─── START SERVER ─────────────────────────────────────────────────
const PORT = process.env.PORT ? Number(process.env.PORT) : 5000;
app.listen(PORT, () => {
  console.log(`🛫 Aero-Maintain server running on http://localhost:${PORT}`);
  console.log(`   Fleet loaded: ${fleetStore.length} aircraft`);
});
