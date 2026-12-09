import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  input,
  output,
  viewChild,
} from '@angular/core';

export abstract class BottomSheetToken {
  abstract getContentElementRef(): ElementRef<HTMLElement> | undefined;
}

@Component({
  selector: 'ui-bottom-sheet',
  imports: [],
  templateUrl: './bottom-sheet.component.html',
  styleUrl: './bottom-sheet.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '[class.ui-bottom-sheet--open]': 'open()',
  },
  providers: [{ provide: BottomSheetToken, useExisting: BottomSheetComponent }],
})
export class BottomSheetComponent extends BottomSheetToken {
  private readonly contentView = viewChild<ElementRef<HTMLElement>>('content');

  readonly open = input(false);
  readonly title = input<string | null>(null);
  readonly showBackdrop = input(true);
  readonly closeOnBackdrop = input(true);

  readonly closed = output<void>();

  override getContentElementRef() {
    return this.contentView();
  }

  protected emitClose(): void {
    this.closed.emit();
  }

  protected handleBackdropClick(): void {
    if (this.closeOnBackdrop()) {
      this.emitClose();
    }
  }
}
