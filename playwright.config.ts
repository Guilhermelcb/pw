import {defineConfig} from '@playwright/test';
export default defineConfig({testDir:'tests/browser',use:{baseURL:'http://127.0.0.1:5173',viewport:{width:1400,height:900}},webServer:{command:'pnpm dev --port 5173 --strictPort',url:'http://127.0.0.1:5173',reuseExistingServer:!process.env.CI}});
