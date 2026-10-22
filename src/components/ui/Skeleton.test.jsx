import React from 'react';
import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { Skeleton } from './Skeleton';

describe('Skeleton', () => {
  it.each([
    ['rect', 'rounded-control'],
    ['circle', 'rounded-full'],
    ['text', 'rounded-pill'],
    [undefined, 'rounded-control'],
  ])('shape %s is aria-hidden with %s', (shape, cls) => {
    const { container } = render(<Skeleton shape={shape} width={40} height={20} />);
    const el = container.firstChild;
    expect(el).toHaveAttribute('aria-hidden', 'true');
    expect(el).toHaveClass(cls);
  });

  it('converts numeric sizes to px and passes strings through', () => {
    const { container } = render(<Skeleton width={120} height="2rem" />);
    expect(container.firstChild).toHaveStyle({ width: '120px', height: '2rem' });
  });

  it('a circle with only width stays square', () => {
    const { container } = render(<Skeleton shape="circle" width={48} />);
    expect(container.firstChild).toHaveStyle({ width: '48px', height: '48px' });
  });

  it('multi-line text renders a hidden wrapper with a shorter last line', () => {
    const { container } = render(<Skeleton shape="text" lines={3} width={200} height={12} />);
    const wrapper = container.firstChild;
    expect(wrapper).toHaveAttribute('aria-hidden', 'true');
    expect(wrapper).toHaveStyle({ width: '200px' });
    const lines = [...wrapper.children];
    expect(lines).toHaveLength(3);
    lines.forEach((line) => expect(line).toHaveStyle({ height: '12px' }));
    expect(lines[2]).toHaveClass('w-3/5');
    expect(lines[0]).toHaveClass('w-full');
  });

  it('is not exposed to assistive technology', () => {
    const { container } = render(
      <div>
        <Skeleton />
        <Skeleton shape="text" lines={2} />
      </div>,
    );
    const roots = [...container.firstChild.children];
    expect(roots).toHaveLength(2);
    roots.forEach((el) => expect(el).toHaveAttribute('aria-hidden', 'true'));
  });
});
