import { describe, expect, it } from 'vitest';
import { createWidgets } from 'ag-studio-react';
import {
  CHAMA_WIDGET_IDS,
  approvalTrackerWidget,
  chamaWidgetDefinitions,
  chamaWidgets,
  potProgressWidget,
  rotationWheelWidget,
} from '@/app/dashboard/studio/widgets';

const chamaIds = ['pot-progress', 'rotation-wheel', 'approval-tracker'];

describe('CHAMA_WIDGET_IDS', () => {
  it('lists the three ChamaPot widget ids in Compose menu order', () => {
    expect([...CHAMA_WIDGET_IDS]).toEqual(chamaIds);
  });
});

describe('chamaWidgetDefinitions', () => {
  it('holds the three ChamaPot widget definitions, in order, by reference', () => {
    expect(chamaWidgetDefinitions).toHaveLength(3);
    expect(chamaWidgetDefinitions[0]).toBe(potProgressWidget);
    expect(chamaWidgetDefinitions[1]).toBe(rotationWheelWidget);
    expect(chamaWidgetDefinitions[2]).toBe(approvalTrackerWidget);
  });

  it('has definition ids that match CHAMA_WIDGET_IDS', () => {
    expect(chamaWidgetDefinitions.map((definition) => definition.id)).toEqual([...CHAMA_WIDGET_IDS]);
  });
});

describe('chamaWidgets', () => {
  it('puts a ChamaPot menu group first, ahead of Studio\'s own menu groups', () => {
    const defaults = createWidgets({});
    const config = chamaWidgets(defaults);

    expect(config.menu).toEqual([
      { label: 'ChamaPot', widgetIds: chamaIds },
      ...defaults.menu,
    ]);
  });

  it('keeps Studio\'s own menu untouched when it has no groups', () => {
    const config = chamaWidgets({ ...createWidgets({}), menu: [] });

    expect(config.menu).toEqual([{ label: 'ChamaPot', widgetIds: chamaIds }]);
  });

  it('registers the ChamaPot definitions after Studio\'s own widgets, by reference', () => {
    const defaults = createWidgets({});
    const config = chamaWidgets(defaults);

    expect(config.widgets).toHaveLength(defaults.widgets.length + 3);
    const chamaEntries = config.widgets.slice(-3);
    expect(chamaEntries[0]).toBe(potProgressWidget);
    expect(chamaEntries[1]).toBe(rotationWheelWidget);
    expect(chamaEntries[2]).toBe(approvalTrackerWidget);
  });

  it('gives every menu entry a registered widget to place', () => {
    const config = chamaWidgets(createWidgets({}));
    const registeredIds = config.widgets.map((widget) => widget.id);
    const menuIds = config.menu.flatMap((group) => group.widgetIds);

    expect(menuIds.length).toBeGreaterThan(3);
    for (const id of menuIds) {
      expect(registeredIds).toContain(id);
    }
  });

  it('keeps a default type that the menu actually offers', () => {
    const config = chamaWidgets(createWidgets({}));

    expect(config.menu.some((group) => group.widgetIds.includes(config.defaultType))).toBe(true);
  });
});
