import { contextBridge, ipcRenderer } from "electron";

import { createBridge } from "../bridge.js";
import { STAND_INS_OFFERED, type PageStandIns } from "../page-operations.js";

const standIns = ipcRenderer.sendSync(STAND_INS_OFFERED) as PageStandIns | undefined;
contextBridge.exposeInMainWorld("storytree", createBridge((channel, ...args) => ipcRenderer.invoke(channel, ...args), standIns === undefined ? {} : { standIns }));
