import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAppStore } from "./store.js";

describe("toolbar and tab focus layout", () => {
  const { toggleToolbar, toggleFocusLayout, toggleSidebarCollapsed } = useAppStore.getState();

  beforeEach(() => {
    vi.stubGlobal("localStorage", { setItem: vi.fn() });
    useAppStore.setState({ sidebarCollapsed: false, toolbarMode: "open" });
  });

  afterEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
    vi.unstubAllGlobals();
  });

  it("collapses both bars on tab double click and restores them on exit", () => {
    toggleFocusLayout();
    expect(useAppStore.getState()).toMatchObject({ sidebarCollapsed: true, toolbarMode: "auto" });
    toggleFocusLayout();
    expect(useAppStore.getState()).toMatchObject({ sidebarCollapsed: false, toolbarMode: "open" });
  });

  it("preserves an explicitly hidden toolbar across focus mode", () => {
    toggleToolbar();
    toggleFocusLayout();
    toggleFocusLayout();
    expect(useAppStore.getState()).toMatchObject({ sidebarCollapsed: false, toolbarMode: "manual" });
  });

  it("can reveal the toolbar alone while the sidebar stays collapsed", () => {
    toggleFocusLayout();
    toggleToolbar();
    expect(useAppStore.getState()).toMatchObject({ sidebarCollapsed: true, toolbarMode: "open" });
  });

  it("only restores an automatically hidden toolbar when reopening the sidebar", () => {
    toggleSidebarCollapsed();
    expect(useAppStore.getState().toolbarMode).toBe("open");
    toggleSidebarCollapsed();
    toggleFocusLayout();
    toggleSidebarCollapsed();
    expect(useAppStore.getState()).toMatchObject({ sidebarCollapsed: false, toolbarMode: "open" });
  });
});
