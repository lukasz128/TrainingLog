import { Component, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Router } from '@angular/router';
import { AUTH_STORE, LoginCredentials } from 'auth/data-access';
import { ContentContainerComponent } from 'auth/ui';
import { filter } from 'rxjs';
import { LoginFormComponent } from '../login-form/login-form.component';

@Component({
  selector: 'auth-login-page',
  imports: [ContentContainerComponent, LoginFormComponent],
  templateUrl: './login-page.component.html',
  styleUrl: './login-page.component.scss',
})
export class LoginPageComponent {
  private readonly authStore = inject(AUTH_STORE);
  private readonly router = inject(Router);

  constructor() {
    this.authStore.login$
      .pipe(
        filter(({ status }) => status === 'success'),
        takeUntilDestroyed(),
      )
      .subscribe(() => this.router.navigate(['/instance']));
  }

  protected login(model: LoginCredentials): void {
    this.authStore.login(model);
  }
}
