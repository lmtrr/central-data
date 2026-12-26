import type { MenuPlace } from "../../components/menuPlace";
import type { MenuItem } from "../../components/PopupMenu";
import type { Connection } from "../../connections/types";
import type { formEdits } from "../../zeppelin/forms";
import type { notebookIntelligence } from "../../zeppelin/intelligence";
import type { ZeppelinParagraph } from "../../zeppelin/types";
import type { createCellConfigs } from "./cellConfigs";
import type { createCellEdits } from "./cellEdits";
import type { createCellMoves } from "./cellMoves";
import type { createCellPlaces } from "./cellPlaces";
import type { createCellRuns } from "./cellRuns";
import type { createCellSelection } from "./cellSelection";
import type { createCellStructure } from "./cellStructure";
import type { createCellVisibility } from "./cellVisibility";
import type { createInterpreterMenu } from "./interpreterMenu";
import type { Notebook } from "./notebook";
import type { createNoteInterpreters } from "./noteInterpreters";
import type { createRunTimes } from "./runTimes";

/** The parts of the notebook that its cells use. */
export interface CellParts {
  conn: () => Connection;
  notebook: Notebook;
  places: ReturnType<typeof createCellPlaces>;
  edits: ReturnType<typeof createCellEdits>;
  configs: ReturnType<typeof createCellConfigs>;
  visibility: ReturnType<typeof createCellVisibility>;
  structure: ReturnType<typeof createCellStructure>;
  moves: ReturnType<typeof createCellMoves>;
  selection: ReturnType<typeof createCellSelection>;
  runs: ReturnType<typeof createCellRuns>;
  runTimes: ReturnType<typeof createRunTimes>;
  interpreters: ReturnType<typeof createNoteInterpreters>;
  interpreterMenu: ReturnType<typeof createInterpreterMenu>;
  forms: ReturnType<typeof formEdits>;
  intelligence: ReturnType<typeof notebookIntelligence>;
  passwords: (pid: string) => ReadonlySet<string> | undefined;
  wrap: () => boolean;
  /** The place between two cells that shows its buttons. */
  isGapVisible: (index: number) => boolean;
  showGap: (index: number | null) => void;
  /** The class that marks the place of a dragged cell. */
  dropMark: (index: number) => string;
  showDrop: (index: number | undefined) => void;
  menuItems: (cell: ZeppelinParagraph) => MenuItem[];
  openMenu: (menu: MenuPlace & { pid: string }) => void;
  reveal: (pid: string) => void;
  editCode: (pid: string) => Promise<void>;
  /** The text or the problems of a cell changed. */
  edited: () => void;
  focused: (pid: string) => void;
  copied: (text: string) => void;
}

/** What each part of a cell gets. */
export interface CellPartProps {
  cell: ZeppelinParagraph;
  index: number;
  parts: CellParts;
}
