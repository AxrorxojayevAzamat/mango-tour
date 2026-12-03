import { Routes } from '@angular/router';
import { contentResolver, payContentResolver } from './core/content/content.resolver';
import { langMatchGuard } from './core/i18n/lang.guard';
import { DEFAULT_LANG } from './core/i18n/languages';

export const routes: Routes = [
  { path: '', pathMatch: 'full', redirectTo: DEFAULT_LANG },
  // Invoice pay page: rendered in the browser only (see app.routes.server.ts), noindex.
  {
    path: ':lang/pay/:code',
    canMatch: [langMatchGuard],
    resolve: { content: payContentResolver },
    loadComponent: () => import('./pages/pay/pay-page').then((m) => m.PayPage),
  },
  {
    path: ':lang',
    canMatch: [langMatchGuard],
    resolve: { content: contentResolver },
    loadComponent: () => import('./pages/home/home-page').then((m) => m.HomePage),
  },
  { path: '**', redirectTo: DEFAULT_LANG },
];
