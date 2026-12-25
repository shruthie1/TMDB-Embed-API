import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, fireEvent, cleanup } from '@testing-library/react';
import VideoMenu from '../../components/player/VideoMenu';
afterEach(cleanup);
describe('compact provider stream list', () => {
  it('lists every catalog stream directly under NetMirror and makes the whole row selectable', () => {
    const pick=vi.fn();
    const choices=['Netflix','Prime Video','Hotstar'].map((catalog,i)=>({id:`nm${i}`,label:'NetMirror',quality:'720p',source:{id:`nm${i}`,provider:'NetMirror',netmirrorCatalog:catalog,languages:['Telugu']}}));
    const view=render(<VideoMenu open choices={choices} currentId="nm0" onPick={pick}/>);
    fireEvent.click(view.getByRole('menuitemradio',{name:/NetMirror/}));
    expect(view.getAllByRole('menuitemradio')).toHaveLength(3);
    expect(document.activeElement.getAttribute('role')).toBe('menuitemradio');
    fireEvent.click(view.getByText(/Prime Video/));
    expect(pick).toHaveBeenCalledWith(choices[1]);
    fireEvent.keyDown(view.getByRole('menu',{name:'NetMirror'}),{key:'Escape'});
    expect(view.getByRole('menu',{name:'Server'})).toBeTruthy();
    expect(document.activeElement.textContent).toContain('NetMirror');
  });
  it('checks an empty provider on demand and keeps its retry action clickable',()=>{
    const check=vi.fn();
    const view=render(<VideoMenu open choices={[{id:'ct',label:'CastleTV',source:{provider:'CastleTV'}}]} onCheckSources={check}/>);
    fireEvent.click(view.getByRole('menuitemradio',{name:/NetMirror/}));
    expect(check).toHaveBeenCalledTimes(1);
    fireEvent.click(view.getByRole('menuitem',{name:'Check for more streams'}));
    expect(check).toHaveBeenCalledTimes(2);
  });
  it('names a group from the provider record, also when a saved row still says MultiMovies; an unknown provider keeps the row group',()=>{
    const choices=[
      {id:'v0',label:'vidrock',source:{id:'v0',provider:'vidrock'}},
      {id:'g0',label:'gdmirror',source:{id:'g0',provider:'gdmirror'}},
      {id:'h0',label:'hubcloud',source:{id:'h0',provider:'hubcloud',providerGroup:'MultiMovies'}},
      {id:'u0',label:'oddone',source:{id:'u0',provider:'oddone'}},
      {id:'n0',label:'newone',source:{id:'n0',provider:'newone',providerGroup:'Server Group'}},
    ];
    const view=render(<VideoMenu open choices={choices} currentId="v0"/>);
    const names=view.getAllByRole('menuitemradio').map((r)=>r.textContent);
    expect(names.some((t)=>t.startsWith('VidRock'))).toBe(true);
    expect(names.some((t)=>t.startsWith('GD mirror'))).toBe(true);
    expect(names.some((t)=>t.startsWith('HubCloud'))).toBe(true);
    expect(names.some((t)=>t.startsWith('Server Group'))).toBe(true);
    expect(names.some((t)=>t.startsWith('oddone'))).toBe(true);
    expect(names.some((t)=>/^vidrock|^MultiMovies/.test(t))).toBe(false);
  });
});
