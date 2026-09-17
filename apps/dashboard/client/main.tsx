import { Component } from "react";
import type { ErrorInfo, ReactNode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App.js";
import "./styles.css";

class DashboardBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  override componentDidCatch(_error: Error, _info: ErrorInfo): void {
    document.title = "Dashboard unavailable | Context Overflow";
  }
  override render() {
    if (this.state.failed) return <main className="fatal-error" role="alert"><h1>The dashboard could not render this snapshot.</h1><p>No substitute data was displayed. Reload the local dashboard to try again.</p><button className="button button-primary" onClick={() => location.reload()}>Reload dashboard</button></main>;
    return this.props.children;
  }
}

const root = document.getElementById("root");
if (root === null) throw new Error("The dashboard mount point is missing.");
createRoot(root).render(<DashboardBoundary><App/></DashboardBoundary>);
