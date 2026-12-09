import {
  ChangeDetectionStrategy,
  Component,
  inject,
  model,
  output,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActionSheetService, ShowActionParams } from 'common';
import { FilledButtonComponent, IconButtonComponent } from 'ui/button';
import { CheckboxComponent } from 'ui/checkbox';
import { BottomSheetToken } from 'ui/common';
import { IconDirective } from 'ui/icon';
import { SetInputComponent } from '../set-input/set-input.component';

export interface ExerciseSet {
  done: boolean;
  weight: string;
  reps: string;
}

interface PreviousTraining {
  name: string;
  value: {
    value: string;
  }[];
}

@Component({
  selector: 'strength-exercise-sheet',
  imports: [
    FormsModule,
    CheckboxComponent,
    SetInputComponent,
    FilledButtonComponent,
    IconButtonComponent,
    IconDirective,
  ],
  templateUrl: './exercise-sheet.component.html',
  styleUrl: './exercise-sheet.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ExerciseSheetComponent {
  private readonly actionSheet = inject(ActionSheetService);
  private readonly bottomSheet = inject(BottomSheetToken);

  protected readonly previousTrainings = signal<PreviousTraining[]>([
    { name: '26.08', value: [{ value: '50kgx6' }] },
    { name: '20.08', value: [{ value: '45kgx6' }] },
    { name: '06.08', value: [{ value: '40kgx12' }] },
    { name: '28.07', value: [{ value: '100kgx6' }, { value: '100kgx5' }] },
  ]);

  protected readonly selectedPreviousTraining = signal<PreviousTraining | null>(
    this.previousTrainings()[0] || null,
  );

  readonly sets = model.required<ExerciseSet[]>();
  readonly closed = output<void>();
  readonly changed = output<void>();

  protected scrollDown(): void {
    const contentElementRef = this.bottomSheet.getContentElementRef();
    if (contentElementRef == null) return;
    const scrollHeight = contentElementRef.nativeElement.scrollHeight;

    contentElementRef.nativeElement.scrollTo({
      top: scrollHeight,
      behavior: 'smooth',
    });
  }

  protected addSeries(): void {
    this.sets().push({ done: false, weight: '', reps: '' });
    this.changed.emit();
  }

  protected showActions(set: ExerciseSet) {
    const actionParams: ShowActionParams = {
      options: [
        {
          title: 'Add note',
          type: 'normal',
          action: () => {},
        },
        {
          title: 'Remove',
          type: 'delete',
          action: () => this.removeSet(set),
        },
      ],
    };

    this.actionSheet.showActions(actionParams).subscribe();
  }

  private removeSet(set: ExerciseSet): void {
    const setToRemove = this.sets().indexOf(set);

    this.sets().splice(setToRemove, 1);
    const updatedSet = [...this.sets()];

    this.sets.set(updatedSet);
    this.changed.emit();
  }

  protected showPreviousTrainings(): void {
    const actionParams: ShowActionParams = {
      title: 'Pick previous training to see them results',
      options: this.previousTrainings().map((item) => ({
        title: item.name,
        action: () => {
          this.selectedPreviousTraining.set(item);
        },
      })),
    };

    this.actionSheet.showActions(actionParams).subscribe();
  }
}
