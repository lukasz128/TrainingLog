import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { provideRouter, Router } from '@angular/router';
import { AUTH_STORE, AuthActionState, AuthStore } from 'auth/data-access';
import { ENVIRONMENT_CONFIG } from 'common';
import { Subject } from 'rxjs';
import { LoginFormComponent } from '../login-form/login-form.component';
import { LoginPageComponent } from './login-page.component';

const credentials = { email: 'user@example.com', password: 'secret' };

describe('LoginPageComponent', () => {
  let component: LoginPageComponent;
  let fixture: ComponentFixture<LoginPageComponent>;
  let login$: Subject<AuthActionState>;
  let login: jest.Mock;
  let navigate: jest.SpyInstance;

  beforeEach(async () => {
    login$ = new Subject<AuthActionState>();
    login = jest.fn();
    const authStore = { login, login$ } satisfies Partial<AuthStore>;
    await TestBed.configureTestingModule({
      imports: [LoginPageComponent],
      providers: [
        provideRouter([]),
        { provide: AUTH_STORE, useValue: authStore },
        {
          provide: ENVIRONMENT_CONFIG,
          useValue: { production: false, backendMock: false, apiUrl: '/api' },
        },
      ],
    }).compileComponents();

    navigate = jest
      .spyOn(TestBed.inject(Router), 'navigate')
      .mockResolvedValue(true);
    fixture = TestBed.createComponent(LoginPageComponent);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('logs in with the submitted form', () => {
    fixture.debugElement
      .query(By.directive(LoginFormComponent))
      .triggerEventHandler('triggerSubmit', credentials);

    expect(login).toHaveBeenCalledWith(credentials);
    expect(navigate).not.toHaveBeenCalled();
  });

  it('opens the app only after a successful login', () => {
    login$.next({ status: 'idle' });
    login$.next({ status: 'pending' });
    login$.next({ status: 'error', error: new Error('failed') });
    expect(navigate).not.toHaveBeenCalled();

    login$.next({ status: 'success' });

    expect(navigate).toHaveBeenCalledWith(['/instance']);
  });

  it('does not navigate after it was left', () => {
    fixture.destroy();
    login$.next({ status: 'success' });

    expect(navigate).not.toHaveBeenCalled();
  });
});
