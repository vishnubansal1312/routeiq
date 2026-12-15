import { useState, useEffect, useRef, useCallback } from 'react'
import axios from 'axios'

const API = import.meta.env.VITE_API_URL || 'http://localhost:5000'
const TOMTOM_KEY = import.meta.env.VITE_TOMTOM_KEY

// Calculate distance between 2 GPS points in meters
const getDistance = (lat1, lng1, lat2, lng2) => {
  const R = 6371000
  const dLat = ((lat2 - lat1) * Math.PI) / 180
  const dLng = ((lng2 - lng1) * Math.PI) / 180
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
    Math.cos((lat2 * Math.PI) / 180) *
    Math.sin(dLng / 2) ** 2
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
}

// Check if user deviated from route (> 50 meters from any point)
const isOffRoute = (userLat, userLng, routePoints) => {
  if (!routePoints?.length) return false
  const minDist = Math.min(
    ...routePoints.slice(0, 50).map(p =>
      getDistance(userLat, userLng, p[0], p[1])
    )
  )
  return minDist > 50
}

// Parse TomTom instruction to direction icon
const getDirectionIcon = (instruction = '') => {
  const msg = instruction.toLowerCase()
  if (msg.includes('turn right')) return '↱ Turn Right'
  if (msg.includes('turn left')) return '↰ Turn Left'
  if (msg.includes('slight right')) return '↗ Slight Right'
  if (msg.includes('slight left')) return '↖ Slight Left'
  if (msg.includes('sharp right')) return '⤵ Sharp Right'
  if (msg.includes('sharp left')) return '⤴ Sharp Left'
  if (msg.includes('u-turn') || msg.includes('uturn')) return '↩ U-Turn'
  if (msg.includes('roundabout')) return '⟳ Roundabout'
  if (msg.includes('keep right')) return '→ Keep Right'
  if (msg.includes('keep left')) return '← Keep Left'
  if (msg.includes('merge')) return '⇒ Merge'
  if (msg.includes('exit')) return '⎋ Exit'
  if (msg.includes('arrive') || msg.includes('destination')) return '🏁 Arrived'
  if (msg.includes('depart') || msg.includes('head') || msg.includes('start')) return '▶ Start'
  return '↑ Continue'
}

// Voice announcement
const speak = (text) => {
  if (!('speechSynthesis' in window)) return
  window.speechSynthesis.cancel()
  const utter = new SpeechSynthesisUtterance(text)
  utter.lang = 'en-IN'
  utter.rate = 0.9
  utter.volume = 1
  window.speechSynthesis.speak(utter)
}

export default function LiveNavigation({
  route,
  source,
  destination,
  onClose,
  onReroute,
  onLocationUpdate
}) {
  const [userPos, setUserPos] = useState(null)
  const [currentStep, setCurrentStep] = useState(0)
  const [steps, setSteps] = useState([])
  const [distToNext, setDistToNext] = useState(null)
  const [speed, setSpeed] = useState(0)
  const [isRerouting, setIsRerouting] = useState(false)
  const [rerouteCount, setRerouteCount] = useState(0)
  const [arrived, setArrived] = useState(false)
  const [weather, setWeather] = useState(null)
  const [offRoute, setOffRoute] = useState(false)

  const watchRef = useRef(null)
  const lastAnnounceRef = useRef(-1)
  const lastPosRef = useRef(null)
  const lastRerouteRef = useRef(0)

  // Fetch turn-by-turn instructions from TomTom
  const fetchInstructions = useCallback(async (srcLat, srcLng, dstLat, dstLng, routeType = 'fastest') => {
    try {
      const res = await axios.get(
        `https://api.tomtom.com/routing/1/calculateRoute/${srcLat},${srcLng}:${dstLat},${dstLng}/json`,
        {
          params: {
            key: TOMTOM_KEY,
            routeType,
            traffic: true,
            travelMode: 'car',
            instructionsType: 'tagged',
            language: 'en-GB',
            computeTravelTimeFor: 'all'
          }
        }
      )
      const instructions = res.data.routes[0]?.guidance?.instructions || []
      return instructions.map((inst, i) => ({
        id: i,
        message: inst.message || inst.combinedMessage || '',
        point: inst.point,
        routeOffsetInMeters: inst.routeOffsetInMeters || 0,
        drivingSide: inst.drivingSide,
        maneuver: inst.maneuver
      }))
    } catch (e) {
      console.error('Instruction fetch error:', e.message)
      return []
    }
  }, [])

  // Fetch weather at destination
  const fetchWeather = useCallback(async () => {
    if (!destination?.lat) return
    try {
      const res = await axios.get(
        `https://api.openweathermap.org/data/2.5/weather`,
        {
          params: {
            lat: destination.lat,
            lon: destination.lng,
            appid: import.meta.env.VITE_WEATHER_KEY,
            units: 'metric'
          }
        }
      )
      setWeather({
        temp: Math.round(res.data.main.temp),
        description: res.data.weather[0].description,
        icon: res.data.weather[0].icon,
        main: res.data.weather[0].main,
        humidity: res.data.main.humidity,
        windSpeed: res.data.wind.speed
      })
    } catch (e) {
      console.error('Weather error:', e.message)
    }
  }, [destination])

  // Re-route when user goes off track
  const handleReroute = useCallback(async (lat, lng) => {
    const now = Date.now()
    if (now - lastRerouteRef.current < 15000) return // Wait 15s between reroutes
    lastRerouteRef.current = now

    setIsRerouting(true)
    setOffRoute(false)
    speak('Recalculating route')

    try {
      const newInstructions = await fetchInstructions(
        lat, lng,
        destination.lat, destination.lng,
        route?.type || 'fastest'
      )
      setSteps(newInstructions)
      setCurrentStep(0)
      setRerouteCount(prev => prev + 1)

      if (onReroute) {
        await onReroute({ lat, lng })
      }

      speak('New route found. ' + (newInstructions[0]?.message || ''))
    } catch (e) {
      console.error('Reroute error:', e)
    } finally {
      setIsRerouting(false)
    }
  }, [destination, route, fetchInstructions, onReroute])

  // Initialize navigation
  useEffect(() => {
    // Load instructions
    if (source?.lat && destination?.lat) {
      fetchInstructions(source.lat, source.lng, destination.lat, destination.lng)
        .then(inst => {
          setSteps(inst)
          if (inst[0]) speak('Starting navigation. ' + inst[0].message)
        })
    }

    // Fetch weather
    fetchWeather()

    // Start GPS tracking
    if (!navigator.geolocation) {
      alert('GPS not supported on this device')
      return
    }

    watchRef.current = navigator.geolocation.watchPosition(
      (pos) => {
        const { latitude: lat, longitude: lng, speed: spd } = pos.coords

        setUserPos({ lat, lng })
        setSpeed(Math.round((spd || 0) * 3.6)) // m/s to km/h

        if (onLocationUpdate) onLocationUpdate({ lat, lng })

        // Check arrival at destination
        if (destination?.lat) {
          const distToDest = getDistance(lat, lng, destination.lat, destination.lng)
          if (distToDest < 30) {
            setArrived(true)
            speak('You have arrived at your destination!')
            navigator.geolocation.clearWatch(watchRef.current)
            return
          }
        }

        // Check off-route
        if (route?.geometry) {
          const off = isOffRoute(lat, lng, route.geometry)
          if (off && !isRerouting) {
            setOffRoute(true)
            handleReroute(lat, lng)
          }
        }

        // Update current step based on distance
        setSteps(prevSteps => {
          if (!prevSteps.length) return prevSteps

          let nearestStep = currentStep
          let minDist = Infinity

          for (let i = currentStep; i < Math.min(prevSteps.length, currentStep + 5); i++) {
            const step = prevSteps[i]
            if (!step?.point) continue
            const d = getDistance(lat, lng, step.point.latitude, step.point.longitude)
            if (d < minDist) {
              minDist = d
              nearestStep = i
            }
          }

          setDistToNext(Math.round(minDist))

          // Advance step when within 20 meters
          if (minDist < 20 && nearestStep < prevSteps.length - 1) {
            const nextStep = nearestStep + 1
            setCurrentStep(nextStep)

            // Announce upcoming turn
            if (lastAnnounceRef.current !== nextStep && prevSteps[nextStep]) {
              lastAnnounceRef.current = nextStep
              const dist = distToNext > 150 ? `In ${distToNext} meters, ` : 'Now, '
              speak(dist + prevSteps[nextStep].message)
            }
          }

          return prevSteps
        })

        lastPosRef.current = { lat, lng }
      },
      (err) => console.error('GPS error:', err.message),
      {
        enableHighAccuracy: true,
        maximumAge: 1000,
        timeout: 10000
      }
    )

    return () => {
      if (watchRef.current) navigator.geolocation.clearWatch(watchRef.current)
      window.speechSynthesis?.cancel()
    }
  }, [source, destination, route])

  const currentInstruction = steps[currentStep]
  const nextInstruction = steps[currentStep + 1]
  const remainingSteps = steps.length - currentStep - 1

  if (arrived) {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/90">
        <div className="bg-slate-900 border border-green-500/30 rounded-2xl p-8 text-center max-w-sm mx-4">
          <div className="text-6xl mb-4">🏁</div>
          <h2 className="text-2xl font-bold text-white mb-2">You've Arrived!</h2>
          <p className="text-slate-400 mb-6">You have reached {destination?.name}</p>
          <button
            onClick={onClose}
            className="w-full bg-green-500 hover:bg-green-400 text-white font-semibold py-3 rounded-xl"
          >
            End Navigation
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="fixed bottom-0 left-0 right-0 z-50 pointer-events-none">

      {/* Rerouting Banner */}
      {isRerouting && (
        <div className="pointer-events-auto mb-2 mx-4 bg-yellow-500 text-slate-900 font-semibold text-sm px-4 py-3 rounded-xl flex items-center gap-2 shadow-xl">
          <div className="w-4 h-4 border-2 border-slate-900/30 border-t-slate-900 rounded-full animate-spin" />
          Recalculating route... ({rerouteCount} reroutes)
        </div>
      )}

      {/* Off Route Warning */}
      {offRoute && !isRerouting && (
        <div className="pointer-events-auto mb-2 mx-4 bg-red-500 text-white font-semibold text-sm px-4 py-3 rounded-xl shadow-xl">
          ⚠️ Off route — recalculating...
        </div>
      )}

      {/* Main Navigation Card */}
      <div className="pointer-events-auto bg-slate-900 border-t border-slate-700 shadow-2xl">

        {/* Current Instruction */}
        <div className="bg-blue-600 px-4 py-4 flex items-center gap-4">
          <div className="text-3xl font-bold text-white min-w-12 text-center">
            {currentInstruction ? getDirectionIcon(currentInstruction.message).split(' ')[0] : '↑'}
          </div>
          <div className="flex-1">
            <p className="text-white font-bold text-lg leading-tight">
              {currentInstruction
                ? getDirectionIcon(currentInstruction.message).split(' ').slice(1).join(' ')
                : 'Follow the route'}
            </p>
            {distToNext !== null && (
              <p className="text-blue-200 text-sm mt-0.5">
                {distToNext > 1000
                  ? `In ${(distToNext / 1000).toFixed(1)} km`
                  : `In ${distToNext} m`}
              </p>
            )}
          </div>
          <div className="text-right">
            <p className="text-blue-200 text-xs">Speed</p>
            <p className="text-white font-bold text-xl">{speed}</p>
            <p className="text-blue-200 text-xs">km/h</p>
          </div>
        </div>

        {/* Next Instruction Preview */}
        {nextInstruction && (
          <div className="bg-slate-800 px-4 py-2.5 flex items-center gap-3 border-b border-slate-700">
            <span className="text-slate-400 text-xs font-medium">THEN</span>
            <span className="text-slate-300 text-sm">
              {getDirectionIcon(nextInstruction.message)}
            </span>
          </div>
        )}

        {/* Stats Row */}
        <div className="px-4 py-3 flex items-center justify-between">
          <div className="flex items-center gap-4">
            {/* Steps remaining */}
            <div className="text-center">
              <p className="text-white font-semibold text-sm">{remainingSteps}</p>
              <p className="text-slate-500 text-xs">turns left</p>
            </div>

            {/* Weather at destination */}
            {weather && (
              <div className="flex items-center gap-2 bg-slate-800 rounded-xl px-3 py-1.5">
                <img
                  src={`https://openweathermap.org/img/wn/${weather.icon}.png`}
                  alt="weather"
                  className="w-6 h-6"
                />
                <div>
                  <p className="text-white text-xs font-semibold">{weather.temp}°C</p>
                  <p className="text-slate-400 text-xs capitalize">{weather.description}</p>
                </div>
                {(weather.main === 'Rain' || weather.main === 'Thunderstorm') && (
                  <span className="text-yellow-400 text-xs font-medium">⚠️ Wet roads</span>
                )}
                {weather.main === 'Fog' && (
                  <span className="text-yellow-400 text-xs font-medium">⚠️ Low visibility</span>
                )}
              </div>
            )}
          </div>

          <button
            onClick={() => {
              speak('')
              window.speechSynthesis?.cancel()
              if (watchRef.current) navigator.geolocation.clearWatch(watchRef.current)
              onClose()
            }}
            className="bg-red-500 hover:bg-red-400 text-white text-sm font-semibold px-4 py-2 rounded-xl transition-colors"
          >
            End
          </button>
        </div>

        {/* Step List - collapsible */}
        {steps.length > 0 && (
          <div className="px-4 pb-3 max-h-32 overflow-y-auto border-t border-slate-700">
            <p className="text-slate-500 text-xs py-2 font-medium">ALL TURNS</p>
            {steps.slice(currentStep, currentStep + 5).map((step, i) => (
              <div
                key={step.id}
                className={`flex items-center gap-3 py-1.5 text-sm ${i === 0 ? 'text-blue-400 font-medium' : 'text-slate-400'}`}
              >
                <span className="min-w-6 text-center">{getDirectionIcon(step.message).split(' ')[0]}</span>
                <span className="truncate">{step.message || 'Continue'}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}