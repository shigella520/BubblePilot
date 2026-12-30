import { createRouter, createWebHashHistory } from "vue-router";

import { pageScrollPosition } from "./utils/scroll-policy";

import PluginsView from "./views/PluginsView.vue";
import MemesView from "./views/MemesView.vue";
import AiView from "./views/AiView.vue";
import AutomationView from "./views/AutomationView.vue";
import WorkflowCanvasView from "./views/WorkflowCanvasView.vue";
import DashboardView from "./views/DashboardView.vue";
import ExecutionsView from "./views/ExecutionsView.vue";
import LoginView from "./views/LoginView.vue";
import MessagesView from "./views/MessagesView.vue";
import PermissionsView from "./views/PermissionsView.vue";
import SettingsView from "./views/SettingsView.vue";

export default createRouter({
  history: createWebHashHistory(),
  scrollBehavior: pageScrollPosition,
  routes: [
    { path: "/login", component: LoginView },
    { path: "/", component: DashboardView },
    { path: "/messages", component: MessagesView },
    { path: "/automation", component: AutomationView },
    { path: "/automation/new", component: WorkflowCanvasView },
    { path: "/automation/:workflowId", component: WorkflowCanvasView },
    { path: "/permissions", component: PermissionsView },
    { path: "/plugins", component: PluginsView },
    { path: "/memes", component: MemesView },
    { path: "/ai", component: AiView },
    { path: "/executions", component: ExecutionsView },
    { path: "/settings", component: SettingsView },
    // Keep stale anchor URLs (for example, #search) from rendering an empty
    // RouterView after older sidebar links are still present in a browser tab.
    { path: "/:pathMatch(.*)*", redirect: "/" },
  ],
});
