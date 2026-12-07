# LCD Rotator

Turn the LCD on a Corsair AIO cooler into a dashboard that rotates through slides: clock, weather, radar, PC
temperatures, cameras, videos. You install one small iCUE widget, once. Everything after that is controlled from a web
page on your phone or computer.

![The clock and weather slide: 10:09 AM, 76 degrees and mostly clear](docs/screenshots/slide-clock-weather.png)

|   |   |
|---|---|
| ![System stats](docs/screenshots/slide-system-stats.png) | ![Weather radar](docs/screenshots/slide-weather-radar.png) |
| ![Five-day forecast](docs/screenshots/slide-weather-forecast.png) | ![Sensor history](docs/screenshots/slide-sensor-history.png) |
| ![Fan and pump speeds](docs/screenshots/slide-cooling.png) | ![Weather detail](docs/screenshots/slide-weather-detail.png) |
| ![Home network](docs/screenshots/slide-unifi-network.png) | ![Ambient](docs/screenshots/slide-ambient.png) |

Those use made-up data. There are also slides for [NASA's picture of the day](https://apod.nasa.gov/), your photos, your
videos and UniFi Protect cameras. The radar covers the US only.

## Control it from anywhere in the house

Pause, skip, reorder, change a slide's settings or switch themes, and the LCD follows right away. iCUE stays closed.

<img src="docs/screenshots/control-now.png" alt="The control page: what's on the LCD now, and the rotation" width="68%"> <img src="docs/screenshots/control-phone.png" alt="The control page on a phone" width="26%">

## Thirteen themes

One theme restyles every slide. These are the other twelve.

![Twelve themes: Signal, Graphite, Mono, Slate, Daylight, Blueprint, Swiss, Glass, Editorial, Synthwave, Phosphor and Digital watch](docs/screenshots/themes.png)

## How it works

```
 Windows PC with iCUE                          A Mac or Linux computer
┌───────────────────────────┐   your home    ┌───────────────────────────────┐
│ the widget, on the LCD    │ ◄── network ─► │ LCD Rotator server (Node)     │
│ reads the PC's sensors    │                │ slides, settings, web page    │
└───────────────────────────┘                └───────────────────────────────┘
```

The widget is a small loader: it runs whatever display code the server sends, so new slides and fixes never need a
reinstall. If the server goes away, the LCD keeps rotating on the last copy it had.

## What you need

- **A Corsair pump LCD.** Built for and tested on the 5-inch screen of the iCUE LINK TITAN II. Slides are drawn for its
  1256×696 area, so other screens may not fit.
- **iCUE 5.54 or newer**, on Windows.
- **A Mac or Linux computer that stays on**, to run the server: [Node.js](https://nodejs.org/) 26 or newer, and
  [ffmpeg](https://ffmpeg.org/) for videos and photos. (I haven't tried running the server on Windows.)

This is a personal project that I'm sharing as it is. It works well on my desk, but expect to do some tinkering.

## Set it up

On the computer that will run the server, with its own address in place of `192.168.1.50`:

```sh
git clone https://github.com/jondmatthews/lcd-rotator.git
cd lcd-rotator
npm ci
SERVER_HOSTS=192.168.1.50 npm run package:widget
npm start
```

Then, on the PC with the LCD:

1. Open `http://192.168.1.50:8787`, go to **Settings** and choose **Download widget**.
2. Add the file in iCUE (**Widgets → +**) and put the widget on the LCD.
3. Set your location in **Settings**, then pick your slides on the **Slides** page.

The address is built into the widget, because iCUE only lets a widget talk to addresses it names. Give the server a
fixed address, or list several: `SERVER_HOSTS=my-server.local,192.168.1.50`.

**No LCD?** Run `npm start` and open `http://localhost:8787/display/dev.html` to see the display with pretend sensors.

### In a container

```sh
docker build --build-arg SERVER_HOSTS=192.168.1.50 -t lcd-rotator .
docker run -d --restart unless-stopped -p 8787:8787 -v lcd-rotator:/data lcd-rotator
```

On a Mac with Apple's `container`, copy `deploy.env.example` to `deploy.env`, fill it in, then run `npm run image` and
`npm run service:install`.

### Server settings

All optional, as environment variables:

| Variable | Default | What it does |
|---|---|---|
| `PORT`, `HOST` | `8787`, `0.0.0.0` | Where the server listens. For another port, also set `SERVER_PORT` when packaging the widget. |
| `DATA_DIR` | `data` | Settings, videos and photos. |
| `ALLOWED_HOSTS` | none | Public host names to answer to (see Security). |
| `YOUTUBE` | off | `1` turns on adding videos by YouTube link, and playlists that fill themselves with movie trailers. Needs [yt-dlp](https://github.com/yt-dlp/yt-dlp). Downloading may be against YouTube's terms, so that's your call. In a container, set it when building: `--build-arg YOUTUBE=1`. |

UniFi and NASA keys go in the control page's Settings, as does a TMDB key when YouTube is on.

## Security

**Run this on a home network you trust, and never expose it to the internet.** There's no login: anyone on your network
can open the control page, and see any cameras and photos you've added.

Websites open in your browser can't read from it or change anything. The server answers only its own control page, the widget, and tools that aren't
browsers. It also answers only to IP addresses and local names (`my-server`, or anything ending in `.local`,
`.internal` or `.home.arpa`). To use another name, list it in `ALLOWED_HOSTS`.

## Make your own slide

A slide is one folder in `slides/`, with no registration and no framework. [slides/README.md](slides/README.md) shows how.

```sh
npm test               # unit tests (need ffmpeg)
npm run typecheck
npm run smoke          # the whole thing in headless Chrome
npm run screenshots    # retake the pictures on this page
```

The last two look for Chrome where a Mac keeps it. Elsewhere, set `CHROME_PATH`.

The design notes and plans behind each feature are in [docs/superpowers](docs/superpowers). I built this with
[Claude Code](https://claude.com/claude-code).

## Credits

- Weather: [Open-Meteo](https://open-meteo.com/), under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Its free
  service is for non-commercial use.
- Radar: National Weather Service, through the [Iowa Environmental Mesonet](https://mesonet.agron.iastate.edu/) of Iowa
  State University.
- Map: © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright).
- Pictures of the day: [NASA APOD](https://apod.nasa.gov/) and the photographers it credits.
- Movie listings: [TMDB](https://www.themoviedb.org/). This product uses the TMDB API but is not endorsed or certified by TMDB.
- Digital watch numerals: [DSEG](https://www.keshikan.net/fonts-e.html) by keshikan, under the
  [SIL Open Font License](display/fonts/DSEG-LICENSE.txt).

Not affiliated with or endorsed by Corsair, Ubiquiti, Google or NASA. Corsair, iCUE and UniFi are trademarks of their owners.

## License

[MIT](LICENSE)
