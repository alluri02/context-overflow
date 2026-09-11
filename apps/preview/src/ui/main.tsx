import { Component } from "react";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./styles.css";

class ReceiptBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override render() {
    if (this.state.failed) {
      return <main className="fatal-error" role="alert">
        <span className="eyebrow">Local review paused</span><h1>The receipt could not be displayed safely.</h1>
        <p>Previous panels and decisions are not shown as valid. Reload to read the current receipt; reloading never starts or reopens a review.</p>
        <button type="button" className="button secondary" onClick={() => window.location.reload()}>Reload read-only receipt</button>
      </main>;
    }
    return this.props.children;
  }
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<ReceiptBoundary><App /></ReceiptBoundary>);
