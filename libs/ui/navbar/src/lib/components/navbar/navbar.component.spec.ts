import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NAVBAR_ITEMS_TOKEN, NavbarComponent } from './navbar.component';
import { describe, beforeEach, it } from 'node:test';

describe('NavbarComponent', () => {
  let component: NavbarComponent;
  let fixture: ComponentFixture<NavbarComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [NavbarComponent],
      providers: [{ provide: NAVBAR_ITEMS_TOKEN, useValue: [] }],
    }).compileComponents();

    fixture = TestBed.createComponent(NavbarComponent);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
