import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { ENVIRONMENT_CONFIG } from 'common';
import { Observable } from 'rxjs';
import {
  StrengthActivity,
  StrengthExerciseDictionaryItem,
  StrengthSet,
} from './strength.types';

export interface StrengthHttp {
  getActivities$: () => Observable<StrengthActivity[]>;
  getActiveActivity$: () => Observable<StrengthActivity>;
  getExerciseDictionary$: () => Observable<StrengthExerciseDictionaryItem[]>;
  saveExerciseSets$: (...args: any[]) => Observable<StrengthSet[]>;
  saveExerciseSetsOnUnload: (...args: any[]) => boolean;
}

@Injectable()
export class StrengthHttpService implements StrengthHttp {
  private readonly http = inject(HttpClient);
  private readonly strengthUrl = `${inject(ENVIRONMENT_CONFIG).apiUrl}/activities/strength`;

  getActivities$(): Observable<StrengthActivity[]> {
    return this.http.get<StrengthActivity[]>(this.strengthUrl);
  }

  getActiveActivity$(): Observable<StrengthActivity> {
    return this.http.get<StrengthActivity>(`${this.strengthUrl}/active`);
  }

  getExerciseDictionary$(): Observable<StrengthExerciseDictionaryItem[]> {
    return this.http.get<StrengthExerciseDictionaryItem[]>(
      `${this.strengthUrl}/exercises`,
    );
  }

  saveExerciseSets$(
    exerciseId: string,
    sets: StrengthSet[],
  ): Observable<StrengthSet[]> {
    return this.http.put<StrengthSet[]>(
      `${this.strengthUrl}/exercises/${exerciseId}/sets`,
      sets,
    );
  }

  saveExerciseSetsOnUnload(exerciseId: string, sets: StrengthSet[]): boolean {
    if (globalThis.navigator?.sendBeacon === undefined) {
      return false;
    }

    return globalThis.navigator.sendBeacon(
      `${this.strengthUrl}/exercises/${exerciseId}/sets`,
      new Blob([JSON.stringify(sets)], { type: 'application/json' }),
    );
  }
}
