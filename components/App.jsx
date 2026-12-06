import { Leva } from 'leva'

import Canvas from './Canvas'
import GUI from './GUI'
import HUD from './HUD'

export default function App() {
	return (
		<div className='App'>
			<Canvas />
			<HUD />
			<GUI />
			<Leva
				collapsed={true}
				flat={false}
				titleBar={{ title: 'Controls', position: { x: 0, y: 0 } }}
				fill={false}
				hideCopyButton={false}
				theme={{
					sizes: {
						rootWidth: '320px',
						controlWidth: '160px',
					},
					colors: {
						elevation1: 'rgba(18, 16, 15, 0.92)',
						elevation2: 'rgba(28, 25, 22, 0.94)',
						elevation3: 'rgba(50, 44, 39, 0.95)',
						accent1: '#6e4718',
						accent2: '#85571e',
						accent3: '#a36c28',
						highlight1: '#ffffff',
						highlight2: '#efe9e0',
						highlight3: '#cfc6ba',
					},
				}}
			/>
		</div>
	)
}
