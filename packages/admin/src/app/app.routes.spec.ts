import { Component, provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { startInChat } from './app.routes';

@Component({ template: '' })
class Empty {}

describe('apertura', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([
          { path: '', canActivate: [startInChat], component: Empty },
          { path: 'chat', component: Empty },
        ]),
      ],
    });
  });

  it("all'apertura si parte dalla chat, dopo `/` resta l'elenco dei progetti", async () => {
    const router = TestBed.inject(Router);
    await router.navigateByUrl('/');
    expect(router.url).toBe('/chat');
    await router.navigateByUrl('/');
    expect(router.url).toBe('/');
  });
});
