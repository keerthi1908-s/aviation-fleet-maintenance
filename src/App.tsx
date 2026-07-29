import React, { useState, useEffect } from "react";
import Sidebar from "./components/Sidebar";
import UploadModal from "./components/UploadModal";
import DashboardStats from "./components/DashboardStats";
import DashboardCharts from "./components/DashboardCharts";
import AircraftTable from "./components/AircraftTable";
import AircraftDetails from "./components/AircraftDetails";
import { AircraftData, FleetDashboardSummary } from "./types";
import { Plane, Cpu, Sparkles, RefreshCw, Layers } from "lucide-react";

export default function App() {
  const [fleet, setFleet] = useState<AircraftData[]>([]);
  const [summary, setSummary] = useState<FleetDashboardSummary | null>(null);
  const [selectedAircraftId, setSelectedAircraftId] = useState<string | null>(null);
  const [isUploadOpen, setIsUploadOpen] = useState(false);
  const [isPredicting, setIsPredicting] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Synchronizes full fleet metrics from the server
  const fetchFleetAndDashboard = async () => {
    try {
      const [fleetRes, dashboardRes] = await Promise.all([
        fetch("/api/fleet"),
        fetch("/api/dashboard")
      ]);

      if (!fleetRes.ok || !dashboardRes.ok) {
        throw new Error("Failed to contact predictive maintenance backend endpoints.");
      }

      const fleetData = await fleetRes.json();
      const dashboardData = await dashboardRes.json();

      setFleet(fleetData);
      setSummary(dashboardData);
      setError(null);
    } catch (err: any) {
      console.error(err);
      setError("Unable to connect to the predictive backend server. Please verify connections.");
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    fetchFleetAndDashboard();
  }, []);

  // Resets the in-memory backend fleet to default demo data
  const handleResetDemo = async () => {
    setIsLoading(true);
    try {
      const res = await fetch("/api/reset-fleet", { method: "POST" });
      if (!res.ok) throw new Error("Reset call failed.");
      await fetchFleetAndDashboard();
      setSelectedAircraftId(null);
    } catch (err: any) {
      setError("Failed to restore default fleet profiles.");
      setIsLoading(false);
    }
  };

  // Triggers backend LightGBM-like sensor calculations
  const handleTriggerPredict = async () => {
    setIsPredicting(true);
    try {
      const res = await fetch("/api/predict", { method: "POST" });
      if (!res.ok) throw new Error("Prediction trigger failed.");
      await fetchFleetAndDashboard();
    } catch (err: any) {
      setError("Prediction algorithms failed to execute.");
    } finally {
      setIsPredicting(false);
    }
  };

  // Triggered when upload completes
  const handleUploadSuccess = (newFleet: AircraftData[]) => {
    fetchFleetAndDashboard();
    setSelectedAircraftId(null);
  };

  // Update a single aircraft's state (e.g. after running Gemini)
  const handleUpdateAircraft = (updated: AircraftData) => {
    setFleet((prev) => prev.map((ac) => ac.aircraftId === updated.aircraftId ? updated : ac));
    // If the currently viewed details page is the one updated, refresh it
    if (selectedAircraftId === updated.aircraftId) {
      setSelectedAircraftId(null);
      setTimeout(() => setSelectedAircraftId(updated.aircraftId), 10);
    }
  };

  const selectedAircraft = fleet.find((ac) => ac.aircraftId === selectedAircraftId);

  return (
    <div className="flex bg-[#f8fafc] text-[#0f172a] font-sans overflow-hidden h-screen w-full">
      
      {/* 1. Global Navigation Sidebar */}
      <Sidebar
        onResetDemo={handleResetDemo}
        onOpenUpload={() => setIsUploadOpen(true)}
        isPredicting={isPredicting}
        onTriggerPredict={handleTriggerPredict}
      />

      {/* 2. Main Workspace Layout */}
      <main className="flex-1 flex flex-col h-screen overflow-hidden">
        
        {/* Enterprise Aviation Header (Technical theme white banner) */}
        <header className="h-16 bg-white border-b border-slate-200 px-8 flex items-center justify-between shrink-0 print:hidden shadow-sm">
          <div className="flex items-center gap-4">
            <h1 className="text-lg font-black tracking-tight text-slate-900">Fleet Predictive Insights</h1>
            <span className="px-2 py-0.5 bg-blue-100 text-blue-700 text-[10px] font-bold rounded uppercase tracking-wider font-mono">Real-Time Data</span>
          </div>
          
          <div className="flex items-center gap-3">
            <button
              onClick={() => setIsUploadOpen(true)}
              className="px-4 py-2 bg-blue-600 text-white rounded-md text-xs font-bold uppercase tracking-wider transition-all hover:bg-blue-700 cursor-pointer shadow-sm"
              id="header-btn-upload"
            >
              Upload .XLSX
            </button>
          </div>
        </header>

        {/* Workspace Insets */}
        <div className="flex-1 p-8 space-y-6 overflow-y-auto">
          
          {error && (
            <div className="p-4 bg-rose-50 border border-rose-200 text-rose-800 text-xs rounded-xl flex items-center space-x-2">
              <span className="font-bold">SYSTEM ERROR:</span>
              <span>{error}</span>
            </div>
          )}

          {isLoading ? (
            <div className="h-96 flex flex-col items-center justify-center space-y-4">
              <div className="p-4 bg-blue-50 text-blue-600 rounded-full animate-bounce">
                <Plane className="h-8 w-8 animate-pulse" />
              </div>
              <p className="text-xs text-slate-500 font-mono">Initializing Aero IoT Fleet Datastores...</p>
            </div>
          ) : selectedAircraftId && selectedAircraft ? (
            /* --- DETAIL HEALTH REPORT VIEW --- */
            <AircraftDetails
              aircraft={selectedAircraft}
              onBack={() => setSelectedAircraftId(null)}
              onUpdateAircraft={handleUpdateAircraft}
            />
          ) : (
            /* --- PRIMARY DASHBOARD VIEW --- */
            <div className="space-y-6 animate-in fade-in duration-200">
              
              {/* Dashboard Metric Summary Insets */}
              {summary && <DashboardStats summary={summary} />}

              {/* Graphical Charts Panel */}
              {summary && <DashboardCharts summary={summary} />}

              {/* Interactive Fleet Table Inset */}
              <div className="space-y-3">
                <AircraftTable
                  aircraftList={fleet}
                  onSelectAircraft={(id) => setSelectedAircraftId(id)}
                />
              </div>

            </div>
          )}

        </div>

        {/* Status Bar Footer */}
        <footer className="h-8 bg-[#0f172a] text-white flex items-center px-8 justify-between text-[10px] font-mono shrink-0 select-none">
          <div className="flex gap-6">
            <span className="flex items-center gap-1.5">
              <span className="w-1.5 h-1.5 bg-green-400 rounded-full animate-pulse"></span> 
              SYSTEM OK
            </span>
            <span className="flex items-center gap-1.5">
              <span className="w-1.5 h-1.5 bg-blue-400 rounded-full"></span> 
              DATA SYNCED
            </span>
          </div>
          <div>GEMINI AI INSIGHTS ENGINE: READY</div>
        </footer>
      </main>

      {/* 3. Upload File Modal overlay */}
      {isUploadOpen && (
        <UploadModal
          onClose={() => setIsUploadOpen(false)}
          onUploadSuccess={handleUploadSuccess}
        />
      )}

    </div>
  );
}
