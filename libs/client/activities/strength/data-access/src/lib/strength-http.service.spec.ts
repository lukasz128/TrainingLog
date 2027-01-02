import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { ENVIRONMENT_CONFIG } from 'common';
import { StrengthHttpService } from './strength-http.service';

describe.each(['/api', 'https://api.example.com/api'])(
  'StrengthHttpService with the API at %s',
  (apiUrl) => {
    let service: StrengthHttpService;
    let http: HttpTestingController;

    beforeEach(() => {
      TestBed.configureTestingModule({
        providers: [
          StrengthHttpService,
          provideHttpClient(),
          provideHttpClientTesting(),
          {
            provide: ENVIRONMENT_CONFIG,
            useValue: { production: false, backendMock: false, apiUrl },
          },
        ],
      });
      service = TestBed.inject(StrengthHttpService);
      http = TestBed.inject(HttpTestingController);
    });

    afterEach(() => http.verify());

    it('sends its requests to the configured API', () => {
      service.getActivities$().subscribe();
      service.getActiveActivity$().subscribe();
      service.getExerciseDictionary$().subscribe();
      service.saveExerciseSets$('exercise-1', []).subscribe();

      const url = `${apiUrl}/activities/strength`;
      http.expectOne({ method: 'GET', url });
      http.expectOne({ method: 'GET', url: `${url}/active` });
      http.expectOne({ method: 'GET', url: `${url}/exercises` });
      http.expectOne({
        method: 'PUT',
        url: `${url}/exercises/exercise-1/sets`,
      });
    });
  },
);
