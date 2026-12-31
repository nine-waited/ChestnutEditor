import { expect, it, vi } from "vitest";
import { importAndOpenPickedMarkdownFiles } from "./markdown-bundle-import.js";

const mocks = vi.hoisted(() => ({
  copy: vi.fn(),
  select: vi.fn(),
  openOffice: vi.fn(),
  openFile: vi.fn(),
  status: vi.fn(),
}));

vi.mock("@chestnut/storage-adapters", () => ({
  pickMarkdownFiles: async () => ["C:\\表 格.XLSX", "C:\\~$表 格.XLSX"],
  copyPathsIntoDir: mocks.copy,
}));
vi.mock("./store.js", () => ({
  vaultService: {
    getAdapter: () => ({ kind: "tauri", getAbsolutePath: (dir: string) => `D:/vault/${dir}` }),
  },
  workspaceStore: { openOffice: mocks.openOffice, openFile: mocks.openFile },
  useAppStore: { getState: () => ({ refreshTree: vi.fn(), setStatusText: mocks.status }) },
}));
vi.mock("./file-tree-selection.js", () => ({ fileTreeSelection: { setSelectedFilePath: mocks.select } }));
vi.mock("./file-tree-expand-context.js", () => ({ revealFileInTreeWhenReady: vi.fn() }));
vi.mock("./i18n/index.js", () => ({ getT: () => (key: string) => key }));
vi.mock("./export-progress.js", () => ({
  useExportProgressStore: {
    getState: () => ({ start: vi.fn(), setProgress: vi.fn(), finishSuccess: vi.fn(), fail: vi.fn() }),
  },
}));

it("opens the actual copied workbook in Office, skipping lock files and text IO", async () => {
  mocks.copy.mockResolvedValueOnce(["D:/vault/报表/表 格-2.XLSX"]);
  await importAndOpenPickedMarkdownFiles("报表");
  expect(mocks.copy).toHaveBeenCalledExactlyOnceWith(["C:\\表 格.XLSX"], "D:/vault/报表");
  expect(mocks.select).toHaveBeenCalledWith("报表/表 格-2.XLSX");
  expect(mocks.openOffice).toHaveBeenCalledWith("报表/表 格-2.XLSX");
  expect(mocks.openFile).not.toHaveBeenCalled();
  expect(mocks.status).toHaveBeenCalledWith("status.importMarkdownSuccess");
});
